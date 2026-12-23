package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/store"
)

// fakeJira holds one number field per issue key on jiraSite. RATE answers
// 429, NOSCREEN 400, and STUCK accepts a write and keeps nothing.
var fakeJira = struct {
	sync.Mutex
	values        map[string]float64
	nextPutStatus map[string]int
	moved         map[string]string
	puts          []string
	onCall        func(plugin.FetchRequest, string)
	flakyReadback bool
}{values: map[string]float64{}}

func fakeJiraField(r plugin.FetchRequest, key string) (*plugin.FetchResponse, error) {
	fakeJira.Lock()
	onCall := fakeJira.onCall
	requested := key
	if moved := fakeJira.moved[key]; moved != "" {
		key = moved
	}
	defer func() {
		fakeJira.Unlock()
		if onCall != nil {
			onCall(r, requested)
		}
	}()
	switch {
	case strings.HasPrefix(key, "RATE"):
		return &plugin.FetchResponse{Status: 429, Headers: map[string]string{"retry-after": "3"}, Body: []byte("UPSTREAM-SECRET")}, nil
	case strings.HasPrefix(key, "NOSCREEN"):
		return &plugin.FetchResponse{Status: 400, Body: []byte("UPSTREAM-SECRET")}, nil
	}
	if _, held := fakeJira.values[key]; held && r.Method == "GET" {
		// FLAKY, RBDENY and RBRATE fail only the readback after a write.
		if strings.HasPrefix(key, "FLAKY") && !fakeJira.flakyReadback {
			fakeJira.flakyReadback = true
			return &plugin.FetchResponse{Status: 500, Body: []byte("UPSTREAM-SECRET")}, nil
		}
		if strings.HasPrefix(key, "RBRATE") {
			return &plugin.FetchResponse{Status: 429, Body: []byte("UPSTREAM-SECRET")}, nil
		}
		if strings.HasPrefix(key, "RBDENY") {
			return &plugin.FetchResponse{Status: 403, Body: []byte("UPSTREAM-SECRET")}, nil
		}
	}
	if r.Method == "PUT" {
		fakeJira.puts = append(fakeJira.puts, r.URL+" "+string(r.Body))
		if status := fakeJira.nextPutStatus[key]; status != 0 {
			delete(fakeJira.nextPutStatus, key)
			return &plugin.FetchResponse{Status: status, Body: []byte("UPSTREAM-SECRET")}, nil
		}
		if key == "REFRESH-1" && len(fakeJira.puts) == 1 {
			return &plugin.FetchResponse{Status: http.StatusUnauthorized}, nil
		}
		var b struct {
			Fields map[string]float64 `json:"fields"`
		}
		_ = json.Unmarshal(r.Body, &b)
		if !strings.HasPrefix(key, "STUCK") {
			for _, v := range b.Fields {
				fakeJira.values[key] = v
			}
		}
		if strings.HasPrefix(key, "LOST") {
			return &plugin.FetchResponse{Status: 500, Body: []byte("UPSTREAM-SECRET")}, nil
		}
		return &plugin.FetchResponse{Status: 204}, nil
	}
	_, field, _ := strings.Cut(r.URL, "?fields=")
	fields := map[string]any{field: nil}
	if v, ok := fakeJira.values[key]; ok {
		fields[field] = v
	}
	body, _ := json.Marshal(map[string]any{"key": key, "fields": fields})
	return &plugin.FetchResponse{Status: 200, Body: body}, nil
}

const jiraField = "customfield_10026"

// writeRoom is jiraRoom with a write grant, the space's field on jiraSite,
// and an empty fake Jira.
func (e *jiraEnv) writeRoom(t *testing.T) (ada, bob *http.Cookie, sessionID string) {
	t.Helper()
	ada, bob, sessionID = e.jiraRoom(t)
	e.exec(t, "update jira_user_connections set scopes = '{read:jira-work,write:issue:jira,offline_access}'")
	e.exec(t, "update spaces set jira_cloud_id = $2, jira_estimate_field = $3 where id = (select space_id from sessions where id = $1)", sessionID, jiraSite, jiraField)
	fakeJira.Lock()
	fakeJira.values, fakeJira.puts, fakeJira.onCall = map[string]float64{}, nil, nil
	fakeJira.flakyReadback = false
	fakeJira.moved = map[string]string{}
	fakeJira.nextPutStatus = map[string]int{}
	fakeJira.Unlock()
	return ada, bob, sessionID
}

func (e *jiraEnv) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := e.pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

// story adds an estimated story; cloud "" leaves it without provenance.
func (e *jiraEnv) story(t *testing.T, sessionID, ref, estimate, cloud string) string {
	t.Helper()
	var id string
	var c, k any
	if cloud != "" {
		c, k = cloud, ref
	}
	if err := e.pool.QueryRow(context.Background(), `insert into stories (session_id, title, ref, estimate, status, position, jira_cloud_id, jira_key)
		values ($1, 'T', $2, $3, 'estimated', (select count(*) from stories where session_id = $1), $4, $5) returning id::text`,
		sessionID, ref, estimate, c, k).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

type writeAnswer struct {
	Results []jiraWriteResult `json:"results"`
}

func (e *jiraEnv) write(t *testing.T, sessionID string, who *http.Cookie, body string) (int, map[string]jiraWriteResult, string) {
	t.Helper()
	code, results, raw, err := e.writeRequest(sessionID, who, body)
	if err != nil {
		t.Fatal(err)
	}
	return code, results, raw
}

func (e *jiraEnv) writeRequest(sessionID string, who *http.Cookie, body string) (int, map[string]jiraWriteResult, string, error) {
	req, err := http.NewRequest("POST", e.srv.URL+"/api/sessions/"+sessionID+"/jira/write", strings.NewReader(body))
	if err != nil {
		return 0, nil, "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(who)
	resp, err := e.srv.Client().Do(req)
	if err != nil {
		return 0, nil, "", err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, nil, "", err
	}
	if strings.Contains(string(raw), "UPSTREAM-SECRET") {
		return 0, nil, "", fmt.Errorf("a Jira body was forwarded: %s", raw)
	}
	var a writeAnswer
	if resp.StatusCode == http.StatusOK {
		if err := json.Unmarshal(raw, &a); err != nil {
			return 0, nil, "", err
		}
	}
	out := map[string]jiraWriteResult{}
	for _, r := range a.Results {
		out[r.StoryID] = r
	}
	return resp.StatusCode, out, string(raw), nil
}

func writeItem(id, ref, estimate string, approval ...string) string {
	return fmt.Sprintf(`{"storyId":%q,"ref":%q,"estimate":%q%s}`, id, ref, estimate, strings.Join(approval, ""))
}

func writeBatch(items ...string) string {
	return `{"items":[` + strings.Join(items, ",") + `]}`
}

func confirmJira(key string) string {
	return fmt.Sprintf(`,"confirm":{"key":%q,"site":%q,"field":%q}`, key, jiraSite, jiraField)
}

func replaceJira(key string, value float64) string {
	return fmt.Sprintf(`,"replace":{"key":%q,"site":%q,"field":%q,"current":%v}`, key, jiraSite, jiraField, value)
}

func fakeJiraMovedKey(key string) string {
	fakeJira.Lock()
	defer fakeJira.Unlock()
	if moved := fakeJira.moved[key]; moved != "" {
		return moved
	}
	return key
}

func setJira(key string, v float64) {
	fakeJira.Lock()
	defer fakeJira.Unlock()
	fakeJira.values[key] = v
}

func rejectNextJiraPut(key string, status int) {
	fakeJira.Lock()
	defer fakeJira.Unlock()
	fakeJira.nextPutStatus[key] = status
}

func onJiraFieldCall(t *testing.T, f func(plugin.FetchRequest, string)) {
	t.Helper()
	fakeJira.Lock()
	fakeJira.onCall = f
	fakeJira.Unlock()
	t.Cleanup(func() {
		fakeJira.Lock()
		fakeJira.onCall = nil
		fakeJira.Unlock()
	})
}

func (e *jiraEnv) jiraCalls() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return *e.calls
}

func jiraPuts() []string {
	fakeJira.Lock()
	defer fakeJira.Unlock()
	return slices.Clone(fakeJira.puts)
}

func jiraValue(key string) (float64, bool) {
	fakeJira.Lock()
	defer fakeJira.Unlock()
	v, ok := fakeJira.values[key]
	return v, ok
}

// Every outcome, in an ended room.
func TestJiraWriteOutcomesInEndedRoom(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	e.exec(t, "update sessions set ended_at = now() where id = $1", id)
	eight := e.story(t, id, "ABC-1", "8", jiraSite)
	half := e.story(t, id, "ABC-2", "½", jiraSite)
	coffee := e.story(t, id, "ABC-3", "?", jiraSite)
	held := e.story(t, id, "ABC-4", "8", jiraSite)
	stuck := e.story(t, id, "STUCK-1", "3", jiraSite)
	screen := e.story(t, id, "NOSCREEN-1", "3", jiraSite)
	foreign := e.story(t, id, "ABC-5", "3", "22222222-2222-4222-8222-222222222222")
	typed := e.story(t, id, "see notes", "3", "")
	setJira("ABC-4", 5)
	noBodiesLogged(t)

	code, got, raw := e.write(t, id, ada, writeBatch(writeItem(eight, "ABC-1", "8"), writeItem(half, "ABC-2", "½"), writeItem(coffee, "ABC-3", "?"),
		writeItem(held, "ABC-4", "8"), writeItem(stuck, "STUCK-1", "3"), writeItem(screen, "NOSCREEN-1", "3"),
		writeItem(foreign, "ABC-5", "3"), writeItem(typed, "see notes", "3")))
	if code != http.StatusOK || len(got) != 8 {
		t.Fatalf("write all: %d %s", code, raw)
	}
	want := map[string]string{eight: "written", half: "written", coffee: "refused:not a number", held: "conflict",
		stuck: "not_applied:Jira did not keep the value", screen: "refused:the field is not on this issue's edit screen",
		foreign: "refused:imported from a different Jira site", typed: "refused:not imported from Jira"}
	for sid, w := range want {
		g := got[sid].Outcome
		if got[sid].Reason != "" {
			g += ":" + got[sid].Reason
		}
		if g != w {
			t.Errorf("%s: %q, want %q", sid, g, w)
		}
	}
	if got[eight].Key != "ABC-1" {
		t.Errorf("written key = %q", got[eight].Key)
	}
	if r := got[held]; r.Current == nil || *r.Current != 5 || r.Key != "ABC-4" || r.Site != jiraSite || r.Field != jiraField {
		t.Errorf("conflict = %+v", r)
	}
	if v, _ := jiraValue("ABC-1"); v != 8 {
		t.Errorf("ABC-1 = %v", v)
	}
	if v, _ := jiraValue("ABC-2"); v != 0.5 {
		t.Errorf("ABC-2 = %v", v)
	}
	if v, _ := jiraValue("ABC-4"); v != 5 {
		t.Errorf("a conflict was written: ABC-4 = %v", v)
	}
	for _, p := range jiraPuts() {
		if strings.Contains(p, "notifyUsers") || strings.Contains(p, "?") {
			t.Errorf("a write carried a query: %s", p)
		}
	}

	// Replacing a value that changed after the prompt needs a new approval.
	setJira("ABC-4", 3)
	if _, got, _ = e.write(t, id, ada, writeBatch(writeItem(held, "ABC-4", "8", replaceJira("ABC-4", 5)))); got[held].Outcome != "conflict" || got[held].Current == nil || *got[held].Current != 3 {
		t.Fatalf("stale replace: %+v", got[held])
	}
	if _, got, _ = e.write(t, id, ada, writeBatch(writeItem(held, "ABC-4", "8", replaceJira("ABC-4", 3)))); got[held].Outcome != "replaced" {
		t.Fatalf("replace: %+v", got[held])
	}
	if v, _ := jiraValue("ABC-4"); v != 8 {
		t.Errorf("replaced ABC-4 = %v", v)
	}
	// Jira still holds what Parley last sent: a new estimate overwrites it unasked.
	e.exec(t, "update stories set estimate = '13' where id = $1", eight)
	if _, got, _ = e.write(t, id, ada, writeBatch(writeItem(eight, "ABC-1", "13"))); got[eight].Outcome != "replaced" {
		t.Fatalf("over Parley's own value: %+v", got[eight])
	}
	// Someone changed it in Jira since: asked first.
	setJira("ABC-1", 2)
	e.exec(t, "update stories set estimate = '5' where id = $1", eight)
	if _, got, _ = e.write(t, id, ada, writeBatch(writeItem(eight, "ABC-1", "5"))); got[eight].Outcome != "conflict" {
		t.Fatalf("over a value set in Jira: %+v", got[eight])
	}
}

// A ref with no provenance is read, never written, until it is confirmed;
// confirming stamps the story.
func TestJiraWriteLegacyConfirm(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	legacy := e.story(t, id, "LEG-1", "8", "")
	gone := e.story(t, id, "GONE-1", "8", "")
	under := e.story(t, id, "AB_C-1", "8", "")

	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(legacy, "LEG-1", "8"), writeItem(gone, "GONE-1", "8"), writeItem(under, "AB_C-1", "8")))
	if r := got[legacy]; r.Outcome != "needs_confirm" || r.Key != "LEG-1" || r.Site != jiraSite || r.Field != jiraField || !strings.Contains(r.Summary, "LEG-1") {
		t.Fatalf("unconfirmed: %+v", r)
	}
	// A key Parley may not write to is never stamped, confirmed or not.
	_, under1, _ := e.write(t, id, ada, writeBatch(writeItem(under, "AB_C-1", "8", confirmJira("AB_C-1"))))
	var stamped bool
	_ = e.pool.QueryRow(context.Background(), "select jira_key is not null from stories where id = $1", under).Scan(&stamped)
	if under1[under].Outcome != "refused" || stamped {
		t.Fatalf("unwritable key: %+v, stamped %v", under1[under], stamped)
	}
	if got[gone].Outcome != "refused" {
		t.Fatalf("missing issue: %+v", got[gone])
	}
	_, got, _ = e.write(t, id, ada, writeBatch(writeItem(legacy, "LEG-1", "8", confirmJira("LEG-2"))))
	if got[legacy].Outcome != "needs_confirm" {
		t.Fatalf("a mismatched confirm wrote: %+v", got[legacy])
	}
	if _, ok := jiraValue("LEG-1"); ok || len(jiraPuts()) != 0 {
		t.Fatalf("written before confirm: %v", jiraPuts())
	}
	if got[legacy].Ref != "LEG-1" {
		t.Fatalf("needs_confirm ref = %q", got[legacy].Ref)
	}
	_, got, _ = e.write(t, id, ada, writeBatch(writeItem(legacy, "LEG-1", "8", confirmJira("LEG-1"))))
	if got[legacy].Outcome != "written" || got[legacy].Key != "LEG-1" {
		t.Fatalf("confirmed: %+v", got[legacy])
	}
	var prov string
	_ = e.pool.QueryRow(context.Background(), "select jira_cloud_id || '/' || jira_key from stories where id = $1", legacy).Scan(&prov)
	if prov != jiraSite+"/LEG-1" {
		t.Fatalf("provenance = %q", prov)
	}
}

func TestJiraWriteMovedRefRequiresFreshConfirm(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	story := e.story(t, id, "OLD-1", "3", "")
	move := func(key string) {
		fakeJira.Lock()
		fakeJira.moved["OLD-1"] = key
		fakeJira.Unlock()
	}
	move("NEW-1")
	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "OLD-1", "3")))
	if r := got[story]; r.Outcome != "needs_confirm" || r.Key != "NEW-1" {
		t.Fatalf("first resolved key: %+v", r)
	}
	move("NEW-2")
	_, got, _ = e.write(t, id, ada, writeBatch(writeItem(story, "OLD-1", "3", confirmJira("NEW-1"))))
	if r := got[story]; r.Outcome != "needs_confirm" || r.Key != "NEW-2" || len(jiraPuts()) != 0 {
		t.Fatalf("old resolved key was accepted: %+v, puts %v", r, jiraPuts())
	}
	_, got, _ = e.write(t, id, ada, writeBatch(writeItem(story, "OLD-1", "3", confirmJira("NEW-2"))))
	if r := got[story]; r.Outcome != "written" || r.Key != "NEW-2" {
		t.Fatalf("current resolved key: %+v", r)
	}
}

// A 429 stops the run: that story and every one after it is try_again.
func TestJiraWriteRateLimitStops(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	first := e.story(t, id, "ABC-1", "3", jiraSite)
	rate := e.story(t, id, "RATE-1", "3", jiraSite)
	after := e.story(t, id, "ABC-2", "3", jiraSite)
	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(first, "ABC-1", "3"), writeItem(rate, "RATE-1", "3"), writeItem(after, "ABC-2", "3")))
	if got[first].Outcome != "written" || got[rate].Outcome != "try_again" || got[after].Outcome != "try_again" {
		t.Fatalf("rate limited: %+v", got)
	}
	for _, sid := range []string{rate, after} {
		if got[sid].RetryAfter == nil || *got[sid].RetryAfter != 3 {
			t.Fatalf("missing Retry-After: %+v", got[sid])
		}
	}
	if _, ok := jiraValue("ABC-2"); ok {
		t.Fatal("written after a 429")
	}
}

// Each request gate refuses before Jira is called.
func TestJiraWriteGates(t *testing.T) {
	e := newJiraEnv(t)
	ada, bob, id := e.writeRoom(t)
	s := e.story(t, id, "ABC-1", "3", jiraSite)
	body := writeBatch(writeItem(s, "ABC-1", "3"))
	before := e.jiraCalls()
	if code, _, _ := e.write(t, id, bob, body); code != http.StatusForbidden {
		t.Fatalf("non-facilitator: %d", code)
	}
	if code, _, _ := e.write(t, id, ada, `{}`); code != http.StatusBadRequest {
		t.Fatalf("no stories: %d", code)
	}
	for _, invalid := range []string{
		writeBatch(writeItem(s, "ABC-1", "3"), writeItem(s, "ABC-1", "3")),
		writeBatch(writeItem(s, "ABC-1", "3", `,"confirm":{"key":"ABC-1"}`)),
		writeBatch(writeItem(s, "ABC-1", "3", `,"replace":{"key":"ABC-1","site":"site","field":"field"}`)),
		writeBatch(writeItem(s, "ABC-1", "3", `,"retry":{"key":"ABC-1"}`)),
		writeBatch(writeItem(s, "ABC-1", "3", replaceJira("ABC-1", 1), `,"retry":{"key":"ABC-1","site":"site","field":"field"}`)),
	} {
		if code, _, _ := e.write(t, id, ada, invalid); code != http.StatusBadRequest {
			t.Fatalf("invalid approval or duplicate item: %d %s", code, invalid)
		}
	}
	space := "(select space_id from sessions where id = $1)"
	e.exec(t, "update spaces set jira_cloud_id = null, jira_estimate_field = null where id = "+space, id)
	if code, _, raw := e.write(t, id, ada, body); code != http.StatusConflict || !strings.Contains(raw, "noField") {
		t.Fatalf("no field: %d %s", code, raw)
	}
	e.exec(t, "update spaces set jira_cloud_id = '22222222-2222-4222-8222-222222222222', jira_estimate_field = $2 where id = "+space, id, jiraField)
	if code, _, raw := e.write(t, id, ada, body); code != http.StatusConflict || !strings.Contains(raw, "wrongSite") {
		t.Fatalf("wrong site: %d %s", code, raw)
	}
	e.exec(t, "update spaces set jira_cloud_id = $2 where id = "+space, id, jiraSite)
	e.exec(t, "update jira_user_connections set scopes = '{read:jira-work,offline_access}'")
	if code, _, raw := e.write(t, id, ada, body); code != http.StatusConflict || !strings.Contains(raw, "reconnectWrite") {
		t.Fatalf("read-only grant: %d %s", code, raw)
	}
	e.exec(t, "update jira_user_connections set scopes = '{read:jira-work,write:issue:jira,offline_access}'")

	other := newOrg(t, e.pool, "jira-write-"+randomSlugSuffix(t))
	e.exec(t, "update spaces set org_id = $2 where id = "+space, id, other)
	if code, _, _ := e.write(t, id, ada, body); code != http.StatusNotFound {
		t.Fatalf("foreign org: %d", code)
	}
	if e.jiraCalls() != before {
		t.Fatalf("a refused gate called Atlassian %d times", e.jiraCalls()-before)
	}
	e.exec(t, "update spaces set org_id = (select id from orgs where slug = $2) where id = "+space, id, store.DefaultOrgSlug)
	if code, got, _ := e.write(t, id, ada, body); code != http.StatusOK || got[s].Outcome != "written" {
		t.Fatalf("control: %d %v", code, fmt.Sprint(got))
	}
}

type lockedWriter struct {
	b  *strings.Builder
	mu *sync.Mutex
}

func (w lockedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}

// A readback that fails is try_again, a 429 on it stops the run, and the
// value is not recorded as Parley's own.
func TestJiraWriteReadbackError(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	noBodiesLogged(t)
	flaky := e.story(t, id, "FLAKY-1", "3", jiraSite)
	rate := e.story(t, id, "RBRATE-1", "3", jiraSite)
	after := e.story(t, id, "ABC-1", "3", jiraSite)
	_, got, raw := e.write(t, id, ada, writeBatch(writeItem(flaky, "FLAKY-1", "3"), writeItem(rate, "RBRATE-1", "3"), writeItem(after, "ABC-1", "3")))
	if got[flaky].Outcome != "try_again" || got[rate].Outcome != "try_again" || got[after].Outcome != "try_again" {
		t.Fatalf("readback errors: %s", raw)
	}
	if !strings.HasPrefix(got[rate].Reason, "Jira may have kept the value.") || got[after].Reason != "" {
		t.Fatalf("readback uncertainty leaked to an untouched story or went unreported: %s", raw)
	}
	if _, ok := jiraValue("ABC-1"); ok {
		t.Fatal("written after a 429 on readback")
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), "select count(*) from stories where session_id = $1 and jira_last_sent is not null", id).Scan(&n)
	if n != 0 {
		t.Fatalf("%d unconfirmed values stored as sent", n)
	}
	// Jira becomes readable again. Its value can be reconciled without a PUT
	// or claiming credit for the field.
	if _, got, _ = e.write(t, id, ada, writeBatch(writeItem(flaky, "FLAKY-1", "3"))); got[flaky].Outcome != "matched" || len(jiraPuts()) != 2 {
		t.Fatalf("retry after lost readback: %+v, puts %v", got[flaky], jiraPuts())
	}
	if err := e.pool.QueryRow(context.Background(), "select count(*) from stories where session_id = $1 and jira_last_sent is not null", id).Scan(&n); err != nil || n != 0 {
		t.Fatalf("retry recorded ownership: %d %v", n, err)
	}
}

func TestJiraWriteRetryKeepsDestination(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	story := e.story(t, id, "FLAKY-1", "3", jiraSite)
	item := writeItem(story, "FLAKY-1", "3")
	_, got, _ := e.write(t, id, ada, writeBatch(item))
	if r := got[story]; r.Outcome != "try_again" || r.Key != "FLAKY-1" || r.Site != jiraSite || r.Field != jiraField {
		t.Errorf("retry did not name the attempted destination: %+v", r)
	}

	retry := fmt.Sprintf(`,"retry":{"key":"FLAKY-1","site":%q,"field":%q}`, jiraSite, jiraField)
	e.exec(t, "update spaces set jira_estimate_field = 'customfield_10016' where id = (select space_id from sessions where id = $1)", id)
	before := e.jiraCalls()
	_, got, _ = e.write(t, id, ada, writeBatch(writeItem(story, "FLAKY-1", "3", retry)))
	if got[story].Outcome != "refused" || e.jiraCalls() != before || len(jiraPuts()) != 1 {
		t.Fatalf("retry reached the new destination: %+v, puts %v", got[story], jiraPuts())
	}

	e.exec(t, "update spaces set jira_estimate_field = $2 where id = (select space_id from sessions where id = $1)", id, jiraField)
	otherKey := strings.Replace(retry, "FLAKY-1", "FLAKY-2", 1)
	_, got, _ = e.write(t, id, ada, writeBatch(writeItem(story, "FLAKY-1", "3", otherKey)))
	if got[story].Outcome != "refused" || e.jiraCalls() != before {
		t.Fatalf("retry with a different key reached Jira: %+v", got[story])
	}

	_, got, _ = e.write(t, id, ada, writeBatch(writeItem(story, "FLAKY-1", "3", retry)))
	if got[story].Outcome != "matched" || len(jiraPuts()) != 1 {
		t.Fatalf("retry did not reconcile the original destination: %+v, puts %v", got[story], jiraPuts())
	}
}

func TestJiraWriteRetryAfterDeniedReadback(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	story := e.story(t, id, "RBDENY-1", "3", jiraSite)
	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "RBDENY-1", "3")))
	if r := got[story]; r.Outcome != "try_again" || r.Key != "RBDENY-1" || r.Site != jiraSite || r.Field != jiraField ||
		!strings.Contains(r.Reason, "access changed") || !strings.Contains(r.Reason, "may have kept") || len(jiraPuts()) != 1 {
		t.Fatalf("denied readback did not preserve uncertainty, access error, and original destination: %+v", r)
	}
}

func TestJiraWriteConcurrentFacilitatorsReconcileLostResponse(t *testing.T) {
	e := newJiraEnv(t)
	first, _, firstRoom := e.writeRoom(t)
	second, _, secondRoom := e.writeRoom(t)
	firstStory := e.story(t, firstRoom, "LOST-1", "3", jiraSite)
	secondStory := e.story(t, secondRoom, "LOST-1", "3", jiraSite)
	written, release := make(chan struct{}), make(chan struct{})
	var releaseOnce, writtenOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
		if r.Method == http.MethodPut && key == "LOST-1" {
			first := false
			writtenOnce.Do(func() {
				first = true
				close(written)
			})
			if first {
				<-release
			}
		}
	})
	type response struct {
		item jiraWriteResult
		err  error
	}
	result := make(chan response, 1)
	go func() {
		defer close(result)
		_, got, _, err := e.writeRequest(firstRoom, first, writeBatch(writeItem(firstStory, "LOST-1", "3")))
		result <- response{item: got[firstStory], err: err}
	}()
	defer func() {
		unblock()
		for range result {
		}
	}()
	select {
	case <-written:
	case r := <-result:
		t.Fatalf("first facilitator finished before the PUT: %+v (%v)", r.item, r.err)
	case <-time.After(5 * time.Second):
		t.Fatal("first facilitator's PUT did not arrive")
	}

	before := e.jiraCalls()
	_, got, _ := e.write(t, secondRoom, second, writeBatch(writeItem(secondStory, "LOST-1", "3")))
	if got[secondStory].Outcome != "try_again" || e.jiraCalls() != before || len(jiraPuts()) != 1 {
		t.Fatalf("second facilitator: %+v, puts %v", got[secondStory], jiraPuts())
	}
	unblock()
	if r := <-result; r.err != nil || r.item.Outcome != "try_again" ||
		r.item.Key != "LOST-1" || r.item.Site != jiraSite || r.item.Field != jiraField {
		t.Fatalf("lost write response: %+v (%v)", r.item, r.err)
	}
	_, got, _ = e.write(t, secondRoom, second, writeBatch(writeItem(secondStory, "LOST-1", "3")))
	if got[secondStory].Outcome != "matched" || len(jiraPuts()) != 1 {
		t.Fatalf("second facilitator retry: %+v, puts %v", got[secondStory], jiraPuts())
	}
	_, got, _ = e.write(t, firstRoom, first, writeBatch(writeItem(firstStory, "LOST-1", "3")))
	if got[firstStory].Outcome != "matched" || len(jiraPuts()) != 1 {
		t.Fatalf("first facilitator retry: %+v, puts %v", got[firstStory], jiraPuts())
	}
	var owners int
	if err := e.pool.QueryRow(context.Background(), "select count(*) from stories where id::text = any($1) and jira_last_sent is not null",
		[]string{firstStory, secondStory}).Scan(&owners); err != nil || owners != 0 {
		t.Fatalf("ambiguous write or reconciliation recorded ownership: %d %v", owners, err)
	}
}

func TestJiraWriteRefusesMovedImportedAlias(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	story := e.story(t, id, "OLD-1", "3", jiraSite)
	fakeJira.Lock()
	fakeJira.moved["OLD-1"] = "NEW-2"
	fakeJira.Unlock()
	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "OLD-1", "3")))
	if r := got[story]; r.Outcome != "refused" || r.Current != nil || len(jiraPuts()) != 0 {
		t.Fatalf("moved issue passed the original key's lock: %+v, puts %v", r, jiraPuts())
	}
}

// Each explicit batch is bounded, and the deadline defers untouched items.
func TestJiraWriteLimitAndDeadline(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	var items []string
	for i := 1; i <= 51; i++ {
		ref := fmt.Sprintf("ABC-%d", i)
		items = append(items, writeItem(e.story(t, id, ref, "?", jiraSite), ref, "?"))
	}
	if code, _, raw := e.write(t, id, ada, writeBatch(items...)); code != http.StatusBadRequest {
		t.Fatalf("limit: %d %s", code, raw)
	}
	if code, _, raw := e.write(t, id, ada, `{"all":true}`); code != http.StatusBadRequest {
		t.Fatalf("implicit batch: %d %s", code, raw)
	}
	defer func(d time.Duration) { JiraWriteDeadline = d }(JiraWriteDeadline)
	JiraWriteDeadline = -1
	_, _, raw := e.write(t, id, ada, writeBatch(items[:50]...))
	if strings.Count(raw, `"reason":"time"`) != 50 {
		t.Fatalf("deadline: %s", raw)
	}
}

// Another session's story is never written; a new ref drops provenance.
func TestJiraWriteForeignStoryAndRefEdit(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	_, _, other := e.writeRoom(t)
	foreign := e.story(t, other, "ABC-1", "3", jiraSite)
	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(foreign, "ABC-1", "3")))
	if got[foreign].Outcome != "refused" || len(jiraPuts()) != 0 {
		t.Fatalf("another session's story: %+v", got[foreign])
	}
	mine := e.story(t, id, "ABC-2", "3", jiraSite)
	prov := func() string {
		var p string
		_ = e.pool.QueryRow(context.Background(), "select coalesce(jira_cloud_id, '') || coalesce(jira_key, '') || '/' || coalesce(jira_last_sent::text, '') from stories where id = $1", mine).Scan(&p)
		return p
	}
	patch := func(field, value string) {
		t.Helper()
		var rev int
		_ = e.pool.QueryRow(context.Background(), "select content_revision from stories where id = $1", mine).Scan(&rev)
		if resp, body := doJSON(t, e.srv, "PATCH", "/api/sessions/"+id+"/actions/story", fmt.Sprintf(`{"storyId":%q,%q:%q,"expectedRevision":%d}`, mine, field, value, rev), ada); resp.StatusCode >= 300 {
			t.Fatalf("patch %s: %d %v", field, resp.StatusCode, body)
		}
	}
	e.exec(t, "update stories set jira_last_sent = 3 where id = $1", mine)
	patch("ref", "abc-2")
	if prov() != jiraSite+"ABC-2/3" {
		t.Fatalf("a case-only edit dropped provenance: %q", prov())
	}
	// A confirmed moved issue: the ref names PLAT-9, Jira answered PLAT-10.
	e.exec(t, "update stories set ref = 'PLAT-9', jira_key = 'PLAT-10' where id = $1", mine)
	patch("ref", "plat-9")
	if prov() != jiraSite+"PLAT-10/3" {
		t.Fatalf("a case-only edit of a moved ref dropped provenance: %q", prov())
	}
	patch("title", "Renamed")
	if prov() != jiraSite+"PLAT-10/3" {
		t.Fatalf("a title-only edit touched provenance: %q", prov())
	}
	patch("ref", "PLAT-11")
	if prov() != "/" {
		t.Fatalf("a new ref kept provenance or last sent: %q", prov())
	}
}

func TestJiraWriteRechecksExplicitSnapshots(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	first := e.story(t, id, "ABC-1", "3", jiraSite)
	stale := e.story(t, id, "ABC-5", "3", jiraSite)
	late := e.story(t, id, "ABC-2", "3", jiraSite)
	removed := e.story(t, id, "ABC-3", "3", jiraSite)
	unselected := e.story(t, id, "ABC-4", "3", jiraSite)
	review := e.story(t, id, "ABC-6", "3", jiraSite)
	e.exec(t, "update stories set removed_at = now() where id = $1", removed)
	e.exec(t, "update stories set split_revision = 1, scope_revision = 1, accepted_scope_revision = 0 where id = $1", review)
	edit := make(chan error, 1)
	onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
		if r.Method == http.MethodPut && key == "ABC-1" {
			_, err := e.pool.Exec(context.Background(), "update stories set estimate = '8' where id = $1", late)
			edit <- err
		}
	})
	before := e.jiraCalls()
	code, got, raw := e.write(t, id, ada, writeBatch(writeItem(first, "ABC-1", "3"), writeItem(stale, "ABC-7", "3"),
		writeItem(late, "ABC-2", "3"), writeItem(removed, "ABC-3", "3"), writeItem(review, "ABC-6", "3", `,"scopeRevision":1`)))
	if code != http.StatusOK || got[first].Outcome != "written" || got[late].Outcome != "refused" ||
		got[removed].Outcome != "refused" || got[stale].Outcome != "refused" || got[review].Reason != "the estimate needs review" || got[unselected].Outcome != "" {
		t.Fatalf("mixed batch: %d %s", code, raw)
	}
	if e.jiraCalls()-before != 3 {
		t.Fatalf("changed or unselected stories reached Jira: %d calls", e.jiraCalls()-before)
	}
	if err := <-edit; err != nil {
		t.Fatal(err)
	}
}

func TestJiraWriteRequiresLatestStoryRevisions(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	story := e.story(t, id, "ABC-1", "3", jiraSite)
	// The estimate was accepted again at the same number after a scope change.
	e.exec(t, `update stories set split_revision = 1, content_revision = 2, scope_revision = 1,
		accepted_scope_revision = 1 where id = $1`, story)

	before := e.jiraCalls()
	for _, revisions := range []string{
		`,"contentRevision":1,"scopeRevision":1`,
		`,"contentRevision":2,"scopeRevision":0`,
	} {
		_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "ABC-1", "3", revisions)))
		if got[story].Outcome != "refused" || e.jiraCalls() != before {
			t.Fatalf("stale revisions %s: %+v, Jira calls %d", revisions, got[story], e.jiraCalls()-before)
		}
	}

	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "ABC-1", "3", `,"contentRevision":2,"scopeRevision":1`)))
	if got[story].Outcome != "written" || len(jiraPuts()) != 1 {
		t.Fatalf("latest revisions: %+v, puts %v", got[story], jiraPuts())
	}
}

func TestJiraWriteBaselineBelongsToField(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	story := e.story(t, id, "ABC-1", "3", jiraSite)
	if _, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "ABC-1", "3"))); got[story].Outcome != "written" {
		t.Fatalf("initial write: %+v", got[story])
	}
	e.exec(t, "update stories set estimate = '8' where id = $1", story)
	const otherField = "customfield_10016"
	e.exec(t, "update spaces set jira_estimate_field = $2 where id = (select space_id from sessions where id = $1)", id, otherField)
	for _, approval := range [][]string{nil, {replaceJira("ABC-1", 3)}} {
		_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "ABC-1", "8", approval...)))
		if r := got[story]; r.Outcome != "conflict" || r.Field != otherField || r.Current == nil || *r.Current != 3 || len(jiraPuts()) != 1 {
			t.Fatalf("field change used a stale baseline or approval: %+v, %v", r, jiraPuts())
		}
	}
	// A pre-upgrade writer can update the numeric value without the destination.
	e.exec(t, "update stories set jira_last_sent = 5 where id = $1", story)
	e.exec(t, "update spaces set jira_estimate_field = $2 where id = (select space_id from sessions where id = $1)", id, jiraField)
	setJira("ABC-1", 5)
	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "ABC-1", "8")))
	if got[story].Outcome != "conflict" || len(jiraPuts()) != 1 {
		t.Fatalf("legacy write authorized a different value: %+v", got[story])
	}
}

func TestJiraWriteRefEditDuringWrite(t *testing.T) {
	for _, tc := range []struct {
		method string
		puts   int
	}{{http.MethodGet, 0}, {http.MethodPut, 1}} {
		t.Run(tc.method, func(t *testing.T) {
			e := newJiraEnv(t)
			ada, _, id := e.writeRoom(t)
			story := e.story(t, id, "ABC-1", "3", jiraSite)
			edit := make(chan error, 1)
			onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
				if r.Method == tc.method && key == "ABC-1" {
					_, err := e.pool.Exec(context.Background(), `update stories set ref = 'ABC-2', jira_key = 'ABC-2' where id = $1`, story)
					edit <- err
				}
			})
			_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "ABC-1", "3")))
			want := "refused"
			if tc.method == http.MethodPut {
				want = "try_again"
				if r := got[story]; r.Key != "ABC-1" || r.Site != jiraSite || r.Field != jiraField || r.Reason == "" {
					t.Fatalf("write with a failed baseline guard did not report the original destination: %+v", r)
				}
			}
			if got[story].Outcome != want || len(jiraPuts()) != tc.puts {
				t.Fatalf("ref edit: %+v, puts %v", got[story], jiraPuts())
			}
			select {
			case err := <-edit:
				if err != nil {
					t.Fatal(err)
				}
			default:
				t.Fatal("ref edit did not run")
			}
			var sent *float64
			if err := e.pool.QueryRow(context.Background(), "select jira_last_sent from stories where id = $1", story).Scan(&sent); err != nil || sent != nil {
				t.Fatalf("old write recorded against new ref: %v, %v", sent, err)
			}
		})
	}
}

func TestJiraWriteRechecksAfterTokenRefresh(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	story := e.story(t, id, "REFRESH-1", "3", jiraSite)
	edited := make(chan error, 1)
	var once sync.Once
	onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
		if r.Method == http.MethodPut {
			once.Do(func() {
				_, err := e.pool.Exec(context.Background(), "update spaces set jira_estimate_field = null, jira_cloud_id = null where id = (select space_id from sessions where id = $1)", id)
				edited <- err
			})
		}
	})
	_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "REFRESH-1", "3")))
	if len(jiraPuts()) != 1 || got[story].Outcome != "refused" {
		t.Fatalf("disabled field during token refresh: %+v, puts %v", got[story], jiraPuts())
	}
	if err := <-edited; err != nil {
		t.Fatal(err)
	}
}

func TestJiraWriteAuthorityChangeDuringRead(t *testing.T) {
	for _, tc := range []struct {
		name string
		sql  string
	}{
		{"facilitator", `update sessions se set facilitator_id = (
			select user_id from members where space_id = se.space_id and user_id <> se.facilitator_id limit 1
			) where se.id = $1`},
		{"space membership", `delete from members m using sessions se
			where se.id = $1 and m.space_id = se.space_id and m.user_id = se.facilitator_id`},
		{"org membership", `update org_members om set revoked_at = now()
			from sessions se join spaces sp on sp.id = se.space_id
			where se.id = $1 and om.org_id = sp.org_id and om.user_id = se.facilitator_id`},
		{"Jira grant", rotateRoomJiraGrant},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newJiraEnv(t)
			ada, _, id := e.writeRoom(t)
			story := e.story(t, id, "ABC-1", "3", jiraSite)
			nonnumeric := e.story(t, id, "ABC-3", "?", jiraSite)
			later := e.story(t, id, "ABC-2", "3", jiraSite)
			edit := make(chan error, 1)
			var once sync.Once
			onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
				if r.Method == http.MethodGet && key == "ABC-1" {
					once.Do(func() {
						_, err := e.pool.Exec(context.Background(), tc.sql, id)
						edit <- err
					})
				}
			})
			before := e.jiraCalls()
			_, got, _ := e.write(t, id, ada, writeBatch(writeItem(story, "ABC-1", "3"), writeItem(nonnumeric, "ABC-3", "?"), writeItem(later, "ABC-2", "3")))
			select {
			case err := <-edit:
				if err != nil {
					t.Fatal(err)
				}
			default:
				t.Fatal("authority change did not run")
			}
			if got[story].Outcome != "refused" || got[later].Outcome != "refused" || e.jiraCalls()-before != 1 || len(jiraPuts()) != 0 {
				t.Fatalf("former facilitator reached Jira after the authority change: %+v, puts %v", got, jiraPuts())
			}
		})
	}
}

// noBodiesLogged fails the test if a Jira body reaches the log.
func noBodiesLogged(t *testing.T) {
	var logs strings.Builder
	var mu sync.Mutex
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(lockedWriter{&logs, &mu}, nil)))
	t.Cleanup(func() {
		slog.SetDefault(prev)
		mu.Lock()
		defer mu.Unlock()
		if strings.Contains(logs.String(), "UPSTREAM-SECRET") {
			t.Errorf("a Jira body was logged: %s", logs.String())
		}
	})
}
