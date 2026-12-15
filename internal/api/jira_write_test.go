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
	values map[string]float64
	puts   []string
}{values: map[string]float64{}}

func fakeJiraField(r plugin.FetchRequest, key string) (*plugin.FetchResponse, error) {
	fakeJira.Lock()
	defer fakeJira.Unlock()
	switch {
	case strings.HasPrefix(key, "RATE"):
		return &plugin.FetchResponse{Status: 429, Headers: map[string]string{"retry-after": "3"}, Body: []byte("UPSTREAM-SECRET")}, nil
	case strings.HasPrefix(key, "NOSCREEN"):
		return &plugin.FetchResponse{Status: 400, Body: []byte("UPSTREAM-SECRET")}, nil
	}
	if _, held := fakeJira.values[key]; held && r.Method == "GET" {
		// FLAKY and RBRATE fail only the readback after a write.
		if strings.HasPrefix(key, "FLAKY") {
			return &plugin.FetchResponse{Status: 500, Body: []byte("UPSTREAM-SECRET")}, nil
		}
		if strings.HasPrefix(key, "RBRATE") {
			return &plugin.FetchResponse{Status: 429, Body: []byte("UPSTREAM-SECRET")}, nil
		}
	}
	if r.Method == "PUT" {
		fakeJira.puts = append(fakeJira.puts, r.URL+" "+string(r.Body))
		var b struct {
			Fields map[string]float64 `json:"fields"`
		}
		_ = json.Unmarshal(r.Body, &b)
		if !strings.HasPrefix(key, "STUCK") {
			fakeJira.values[key] = b.Fields[jiraField]
		}
		return &plugin.FetchResponse{Status: 204}, nil
	}
	fields := map[string]any{jiraField: nil}
	if v, ok := fakeJira.values[key]; ok {
		fields[jiraField] = v
	}
	body, _ := json.Marshal(map[string]any{"fields": fields})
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
	fakeJira.values, fakeJira.puts = map[string]float64{}, nil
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
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/sessions/"+sessionID+"/jira/write", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(who)
	resp, err := e.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if strings.Contains(string(raw), "UPSTREAM-SECRET") {
		t.Fatalf("a Jira body was forwarded: %s", raw)
	}
	var a writeAnswer
	_ = json.Unmarshal(raw, &a)
	out := map[string]jiraWriteResult{}
	for _, r := range a.Results {
		out[r.StoryID] = r
	}
	return resp.StatusCode, out, string(raw)
}

func setJira(key string, v float64) {
	fakeJira.Lock()
	defer fakeJira.Unlock()
	fakeJira.values[key] = v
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

	code, got, raw := e.write(t, id, ada, `{"all":true}`)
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
	if c := got[held].Current; c == nil || *c != 5 {
		t.Errorf("conflict current = %v", c)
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

	// Replace answers the conflict.
	if _, got, _ = e.write(t, id, ada, `{"storyIds":["`+held+`"],"replace":["`+held+`"]}`); got[held].Outcome != "replaced" {
		t.Fatalf("replace: %+v", got[held])
	}
	if v, _ := jiraValue("ABC-4"); v != 8 {
		t.Errorf("replaced ABC-4 = %v", v)
	}
	// Jira still holds what Parley last sent: a new estimate overwrites it unasked.
	e.exec(t, "update stories set estimate = '13' where id = $1", eight)
	if _, got, _ = e.write(t, id, ada, `{"storyIds":["`+eight+`"]}`); got[eight].Outcome != "replaced" {
		t.Fatalf("over Parley's own value: %+v", got[eight])
	}
	// Someone changed it in Jira since: asked first.
	setJira("ABC-1", 2)
	e.exec(t, "update stories set estimate = '5' where id = $1", eight)
	if _, got, _ = e.write(t, id, ada, `{"storyIds":["`+eight+`"]}`); got[eight].Outcome != "conflict" {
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

	_, got, _ := e.write(t, id, ada, `{"all":true}`)
	if r := got[legacy]; r.Outcome != "needs_confirm" || r.Key != "LEG-1" || !strings.HasPrefix(r.Summary, "Fix LEG-1") {
		t.Fatalf("unconfirmed: %+v", r)
	}
	// A key Parley may not write to is never stamped, confirmed or not.
	_, under1, _ := e.write(t, id, ada, `{"storyIds":["`+under+`"],"confirm":[{"storyId":"`+under+`","key":"AB_C-1"}]}`)
	var stamped bool
	_ = e.pool.QueryRow(context.Background(), "select jira_key is not null from stories where id = $1", under).Scan(&stamped)
	if under1[under].Outcome != "refused" || stamped {
		t.Fatalf("unwritable key: %+v, stamped %v", under1[under], stamped)
	}
	if got[gone].Outcome != "refused" {
		t.Fatalf("missing issue: %+v", got[gone])
	}
	_, got, _ = e.write(t, id, ada, `{"storyIds":["`+legacy+`"],"confirm":[{"storyId":"`+legacy+`","key":"LEG-2"}]}`)
	if got[legacy].Outcome != "needs_confirm" {
		t.Fatalf("a mismatched confirm wrote: %+v", got[legacy])
	}
	if _, ok := jiraValue("LEG-1"); ok || len(jiraPuts()) != 0 {
		t.Fatalf("written before confirm: %v", jiraPuts())
	}
	if got[legacy].Ref != "LEG-1" {
		t.Fatalf("needs_confirm ref = %q", got[legacy].Ref)
	}
	_, got, _ = e.write(t, id, ada, `{"storyIds":["`+legacy+`"],"confirm":[{"storyId":"`+legacy+`","key":"LEG-1"}]}`)
	if got[legacy].Outcome != "written" || got[legacy].Key != "LEG-1" {
		t.Fatalf("confirmed: %+v", got[legacy])
	}
	var prov string
	_ = e.pool.QueryRow(context.Background(), "select jira_cloud_id || '/' || jira_key from stories where id = $1", legacy).Scan(&prov)
	if prov != jiraSite+"/LEG-1" {
		t.Fatalf("provenance = %q", prov)
	}
}

// A 429 stops the run: that story and every one after it is try_again.
func TestJiraWriteRateLimitStops(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	first := e.story(t, id, "ABC-1", "3", jiraSite)
	rate := e.story(t, id, "RATE-1", "3", jiraSite)
	after := e.story(t, id, "ABC-2", "3", jiraSite)
	_, got, _ := e.write(t, id, ada, `{"all":true}`)
	if got[first].Outcome != "written" || got[rate].Outcome != "try_again" || got[after].Outcome != "try_again" {
		t.Fatalf("rate limited: %+v", got)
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
	body := `{"storyIds":["` + s + `"]}`
	before := *e.calls
	if code, _, _ := e.write(t, id, bob, body); code != http.StatusForbidden {
		t.Fatalf("non-facilitator: %d", code)
	}
	if code, _, _ := e.write(t, id, ada, `{}`); code != http.StatusBadRequest {
		t.Fatalf("no stories: %d", code)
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
	if *e.calls != before {
		t.Fatalf("a refused gate called Atlassian %d times", *e.calls-before)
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
	_, got, raw := e.write(t, id, ada, `{"all":true}`)
	if got[flaky].Outcome != "try_again" || got[rate].Outcome != "try_again" || got[after].Outcome != "try_again" {
		t.Fatalf("readback errors: %s", raw)
	}
	if _, ok := jiraValue("ABC-1"); ok {
		t.Fatal("written after a 429 on readback")
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), "select count(*) from stories where session_id = $1 and jira_last_sent is not null", id).Scan(&n)
	if n != 0 {
		t.Fatalf("%d unconfirmed values stored as sent", n)
	}
}

// Past 50 stories, or past the deadline, the rest answer later.
func TestJiraWriteLimitAndDeadline(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	if _, err := e.pool.Exec(context.Background(), `insert into stories (session_id, title, ref, estimate, status, position, jira_cloud_id, jira_key)
		select $1, 'T', 'ABC-' || g, '?', 'estimated', g, $2, 'ABC-' || g from generate_series(1, 51) g`, id, jiraSite); err != nil {
		t.Fatal(err)
	}
	_, _, raw := e.write(t, id, ada, `{"all":true}`)
	if strings.Count(raw, `"outcome":"later","reason":"limit"`) != 1 || strings.Count(raw, "not a number") != 50 {
		t.Fatalf("limit: %s", raw)
	}
	defer func(d time.Duration) { JiraWriteDeadline = d }(JiraWriteDeadline)
	JiraWriteDeadline = -1
	_, _, raw = e.write(t, id, ada, `{"all":true}`)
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
	_, got, _ := e.write(t, id, ada, `{"storyIds":["`+foreign+`"]}`)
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
	patch("title", "Renamed")
	if prov() != jiraSite+"PLAT-10/3" {
		t.Fatalf("a title-only edit touched provenance: %q", prov())
	}
	patch("ref", "PLAT-11")
	if prov() != "/" {
		t.Fatalf("a new ref kept provenance or last sent: %q", prov())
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
