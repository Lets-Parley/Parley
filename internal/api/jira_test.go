package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/api/custody"
	"github.com/lets-parley/parley/internal/auth"
	"github.com/lets-parley/parley/internal/jira"
	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/principal"
	"github.com/lets-parley/parley/internal/store"
)

const jiraSite = "11111111-1111-4111-8111-111111111111"
const jiraOtherSite = "22222222-2222-4222-8222-222222222222"

// fieldListStatus, when set, is the status the fake answers /field with.
var fieldListStatus atomic.Int32

// fakeAtlassian answers the token endpoint and accessible-resources.
func fakeAtlassian(calls *int, mu *sync.Mutex) jira.Fetch {
	return func(ctx context.Context, r plugin.FetchRequest) (*plugin.FetchResponse, error) {
		mu.Lock()
		*calls++
		mu.Unlock()
		if strings.HasSuffix(r.URL, "/oauth/token") {
			form, _ := url.ParseQuery(string(r.Body))
			scope := ""
			if granted, ok := strings.CutPrefix(form.Get("code"), "scope:"); ok {
				scope = granted
			}
			return &plugin.FetchResponse{Status: 200, Headers: map[string]string{"Content-Type": "application/json"},
				Body: fmt.Appendf(nil, `{"access_token":"at","refresh_token":"rt","expires_in":3600,"token_type":"Bearer","scope":%q}`, scope)}, nil
		}
		if strings.HasSuffix(r.URL, "/ex/jira/"+jiraSite+"/rest/api/3/field") {
			if s := fieldListStatus.Load(); s != 0 {
				return &plugin.FetchResponse{Status: int(s), Body: []byte("UPSTREAM-SECRET")}, nil
			}
			return &plugin.FetchResponse{Status: 200, Body: []byte(`[{"id":"customfield_10016","name":"Story point estimate","custom":true,"schema":{"type":"number"}},` +
				`{"id":"customfield_10026","name":"Story Points","custom":true,"schema":{"type":"number"}},` +
				`{"id":"customfield_10020","name":"Sprint","custom":true,"schema":{"type":"array"}},{"id":"summary","name":"Summary","custom":false,"schema":{"type":"string"}}]`)}, nil
		}
		if strings.HasSuffix(r.URL, "/ex/jira/"+jiraSite+"/rest/api/3/search/jql") {
			if strings.Contains(string(r.Body), "BUDGET-1") {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(70 * time.Millisecond):
					return &plugin.FetchResponse{Status: 400}, nil
				}
			}
			return fakeJiraSearch(r)
		}
		if strings.HasSuffix(r.URL, "/ex/jira/"+jiraOtherSite+"/rest/api/3/search/jql") {
			return &plugin.FetchResponse{Status: 200, Body: []byte(`{"issues":[{"key":"ABC-1","fields":{"summary":"Other site"}}]}`)}, nil
		}
		if key, ok := strings.CutPrefix(r.URL, "https://api.atlassian.com/ex/jira/"+jiraSite+"/rest/api/3/issue/"); ok && (r.Method == "PUT" || strings.Contains(key, "?fields=customfield_")) {
			return fakeJiraField(r, strings.SplitN(key, "?", 2)[0])
		}
		if key, ok := strings.CutPrefix(r.URL, "https://api.atlassian.com/ex/jira/"+jiraSite+"/rest/api/3/issue/"); ok {
			key = strings.TrimSuffix(key, "?fields=summary")
			if key == "BUDGET-1" {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(70 * time.Millisecond):
				}
			}
			if strings.HasPrefix(key, "SLOW") {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(time.Second):
				}
			}
			if strings.HasPrefix(key, "DENY") {
				return &plugin.FetchResponse{Status: 403, Body: []byte("UPSTREAM-SECRET")}, nil
			}
			if strings.HasPrefix(key, "GONE") {
				return &plugin.FetchResponse{Status: 404, Body: []byte("UPSTREAM-SECRET")}, nil
			}
			key = fakeJiraMovedKey(key)
			body, _ := json.Marshal(map[string]any{"key": key, "fields": map[string]string{"summary": "Single " + key}})
			return &plugin.FetchResponse{Status: 200, Body: body}, nil
		}
		return &plugin.FetchResponse{Status: 200, Body: []byte(`[{"id":"` + jiraSite + `","name":"Acme","url":"https://acme.atlassian.net","scopes":["read:jira-work"]}]`)}, nil
	}
}

type jiraEnv struct {
	srv   *httptest.Server
	idp   *fakeIdP
	calls *int
	mu    *sync.Mutex
	clock *time.Time
	pool  *pgxpool.Pool
}

func newJiraEnv(t *testing.T) *jiraEnv {
	t.Helper()
	e := &jiraEnv{idp: newFakeIdP(t), calls: new(int), mu: &sync.Mutex{}, clock: new(time.Time), pool: testPool(t)}
	*e.clock = time.Now()
	e.srv = e.server(t)
	return e
}

func (e *jiraEnv) server(t *testing.T) *httptest.Server {
	t.Helper()
	cipher, err := plugin.NewCipher("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
	if err != nil {
		t.Fatal(err)
	}
	return testServerWith(t, e.pool, Options{
		AllowedOrigin: "http://example.test",
		AuthMode:      ModeOIDC,
		OIDC:          auth.New(auth.Config{Issuer: e.idp.URL, ClientID: "parley-test", RedirectURL: "http://example.test/auth/callback"}),
		Plugins:       &plugin.Store{Pool: e.pool, Cipher: cipher},
		JiraOAuth:     jira.Config{ClientID: "cid", ClientSecret: "cs", Fetch: fakeAtlassian(e.calls, e.mu)},
		Now:           func() time.Time { return *e.clock },
	})
}

// member signs a fresh identity in and enrolls it in the default org.
func (e *jiraEnv) member(t *testing.T, subject string) (*http.Cookie, string) {
	t.Helper()
	e.idp.subject = subject + "-" + randomSlugSuffix(t)
	c := signIn(t, e.srv, e.idp)
	id := userIDOf(t, e.srv, c)
	orgs := &store.Orgs{Pool: e.pool}
	org, err := orgs.Default(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := orgs.AddMember(context.Background(), org.ID, id, store.OrgRoleMember); err != nil {
		t.Fatal(err)
	}
	return c, id
}

// start begins a connection and returns the flow cookie and state.
func (e *jiraEnv) start(t *testing.T, session *http.Cookie) (*http.Cookie, string) {
	t.Helper()
	resp, body := doJSON(t, e.srv, "POST", "/api/orgs/"+store.DefaultOrgSlug+"/jira/connect", "", session)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("connect: %d %v", resp.StatusCode, body)
	}
	u, _ := url.Parse(body["url"].(string))
	if u.Host != "auth.atlassian.com" || u.Query().Get("audience") != "api.atlassian.com" ||
		u.Query().Get("redirect_uri") != "http://example.test/auth/jira/callback" ||
		u.Query().Get("scope") != "read:jira-work offline_access" { // the read tier until write-back ships
		t.Fatalf("authorize url = %s", u)
	}
	for _, c := range resp.Cookies() {
		if c.Name == jiraFlowCookie {
			if c.Path != "/auth/jira" || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.MaxAge != 600 {
				t.Fatalf("flow cookie attributes: %+v", c)
			}
			return c, u.Query().Get("state")
		}
	}
	t.Fatal("no flow cookie")
	return nil, ""
}

func (e *jiraEnv) callback(t *testing.T, query string, cookies ...*http.Cookie) *http.Response {
	t.Helper()
	req, _ := http.NewRequest("GET", e.srv.URL+"/auth/jira/callback?"+query, nil)
	for _, c := range cookies {
		if c != nil {
			req.AddCookie(c)
		}
	}
	client := e.srv.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

func (e *jiraEnv) status(t *testing.T, session *http.Cookie) map[string]any {
	t.Helper()
	resp, body := doJSON(t, e.srv, "GET", "/api/orgs/"+store.DefaultOrgSlug+"/jira/connection", "", session)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: %d", resp.StatusCode)
	}
	return body
}

func TestJiraConnectCallbackStatusDisconnect(t *testing.T) {
	e := newJiraEnv(t)
	session, _ := e.member(t, "ada")
	flow, state := e.start(t, session)
	resp := e.callback(t, "code=c&state="+url.QueryEscape(state), session, flow)
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/profile" || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("callback: %d %v", resp.StatusCode, resp.Header)
	}
	st := e.status(t, session)
	if st["connected"] != true || st["siteName"] != "Acme" || st["cloudId"] != jiraSite {
		t.Fatalf("status = %v", st)
	}
	raw, _ := json.Marshal(st)
	if strings.Contains(string(raw), `"rt"`) || strings.Contains(string(raw), `"at"`) {
		t.Fatalf("status leaks a token: %s", raw)
	}
	if resp, _ := doJSON(t, e.srv, "PUT", "/api/orgs/"+store.DefaultOrgSlug+"/jira/connection/site", `{"cloudId":"22222222-2222-4222-8222-222222222222"}`, session); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("unknown site: %d", resp.StatusCode)
	}
	if resp, _ := doJSON(t, e.srv, "PUT", "/api/orgs/"+store.DefaultOrgSlug+"/jira/connection/site", `{"cloudId":"`+jiraSite+`"}`, session); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("choose site: %d", resp.StatusCode)
	}
	// Replayed: the browser's flow cookie was cleared by the first callback.
	if resp := e.callback(t, "code=c&state="+url.QueryEscape(state), session); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("replay: %d", resp.StatusCode)
	}
	if resp, _ := doJSON(t, e.srv, "DELETE", "/api/orgs/"+store.DefaultOrgSlug+"/jira/connection", "", session); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("disconnect: %d", resp.StatusCode)
	}
	if st := e.status(t, session); st["connected"] != false {
		t.Fatalf("after disconnect: %v", st)
	}
}

// A forged, expired, or another user's state stores nothing and never calls
// Atlassian.
func TestJiraCallbackRefusesForgedExpiredAndForeignState(t *testing.T) {
	e := newJiraEnv(t)
	ada, _ := e.member(t, "ada")
	bob, _ := e.member(t, "bob")
	flow, state := e.start(t, ada)
	tampered := *flow
	tampered.Value = strings.Replace(flow.Value, "-", "0", 1)
	cases := map[string]*http.Response{
		"forged state":    e.callback(t, "code=c&state=nope", ada, flow),
		"tampered cookie": e.callback(t, "code=c&state="+url.QueryEscape(state), ada, &tampered),
		"no cookie":       e.callback(t, "code=c&state="+url.QueryEscape(state), ada),
		"other user":      e.callback(t, "code=c&state="+url.QueryEscape(state), bob, flow),
	}
	*e.clock = e.clock.Add(11 * time.Minute)
	cases["expired"] = e.callback(t, "code=c&state="+url.QueryEscape(state), ada, flow)
	for name, resp := range cases {
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: got %d, want 400", name, resp.StatusCode)
		}
		cleared := false
		for _, c := range resp.Cookies() {
			cleared = cleared || (c.Name == jiraFlowCookie && c.MaxAge < 0)
		}
		if !cleared {
			t.Errorf("%s: flow cookie not cleared", name)
		}
	}
	if resp := e.callback(t, "code=c&state="+url.QueryEscape(state), nil, flow); resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("anonymous: got %d, want 401", resp.StatusCode)
	}
	if *e.calls != 0 {
		t.Fatalf("Atlassian was called %d times", *e.calls)
	}
	for _, c := range []*http.Cookie{ada, bob} {
		if st := e.status(t, c); st["connected"] != false {
			t.Fatalf("a refused callback stored a connection: %v", st)
		}
	}
}

// A link guest or an embedded session never reaches the callback's checks.
func TestJiraCallbackRefusesLinkAndEmbeddedPrincipals(t *testing.T) {
	a := &app{}
	for _, p := range []principal.Principal{{UserID: "u", LinkSessionID: "s"}, {UserID: "u", Embedded: true}} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/auth/jira/callback?state=x&code=c", nil)
		a.handleJiraCallback(w, r.WithContext(principal.With(r.Context(), p)))
		if w.Code != http.StatusUnauthorized {
			t.Errorf("%+v: got %d, want 401", p, w.Code)
		}
	}
}

// Another org's routes answer 404 to a non-member, as every org route does.
func TestJiraForeignOrgIs404(t *testing.T) {
	e := newJiraEnv(t)
	session, _ := e.member(t, "ada")
	slug := "jira-foreign-" + randomSlugSuffix(t)
	newOrg(t, e.pool, slug)
	for _, m := range []string{"POST /jira/connect", "GET /jira/connection", "DELETE /jira/connection", "PUT /jira/connection/site"} {
		method, path, _ := strings.Cut(m, " ")
		if resp, _ := doJSON(t, e.srv, method, "/api/orgs/"+slug+path, `{}`, session); resp.StatusCode != http.StatusNotFound {
			t.Errorf("%s in a foreign org: %d", m, resp.StatusCode)
		}
	}
}

// Keys set but AUTH_MODE=open: off. Keys set without a secret key: 503.
func TestJiraOffInOpenModeAndPausedWithoutKey(t *testing.T) {
	open := testServerWith(t, testPool(t), Options{AllowedOrigin: "http://example.test", JiraOAuth: jira.Config{ClientID: "cid", ClientSecret: "cs"}})
	for _, path := range []string{"/auth/jira/callback", "/api/orgs/" + store.DefaultOrgSlug + "/jira/connection"} {
		if got, _ := requestStatus(open, "GET", path, "", nil); got != http.StatusNotFound {
			t.Errorf("open mode %s: %d, want 404", path, got)
		}
	}
	idp := newFakeIdP(t)
	paused := testServerWith(t, testPool(t), Options{AllowedOrigin: "http://example.test", AuthMode: ModeOIDC,
		OIDC:      auth.New(auth.Config{Issuer: idp.URL, ClientID: "parley-test", RedirectURL: "http://example.test/auth/callback"}),
		JiraOAuth: jira.Config{ClientID: "cid", ClientSecret: "cs"}})
	if got, _ := requestStatus(paused, "GET", "/auth/jira/callback", "", nil); got != http.StatusServiceUnavailable {
		t.Errorf("no PLUGIN_SECRET_KEY: %d, want 503", got)
	}
}

// Revoking the membership deletes the connection in the same transaction, and
// neither way of lifting a revocation brings it back.
func TestJiraRevokeDeletesAndRestoreDoesNotRevive(t *testing.T) {
	e := newJiraEnv(t)
	ctx := context.Background()
	_, adminID := e.member(t, "admin")
	makeOrgAdmin(t, e.pool, adminID)
	orgs := &store.Orgs{Pool: e.pool}
	org, err := orgs.Default(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cs := &custody.Store{Pool: e.pool}
	scope := custody.Scope{OrgID: org.ID, OrgSlug: org.Slug, ActorID: adminID}
	for _, restore := range []func(userID string) error{
		func(userID string) error { return cs.RestoreOrgMember(ctx, scope, userID) },
		func(userID string) error { return orgs.AddMember(ctx, org.ID, userID, store.OrgRoleMember) },
	} {
		session, userID := e.member(t, "ada")
		flow, state := e.start(t, session)
		if resp := e.callback(t, "code=c&state="+url.QueryEscape(state), session, flow); resp.StatusCode != http.StatusFound {
			t.Fatalf("connect: %d", resp.StatusCode)
		}
		if _, _, err := cs.RevokeOrgMember(ctx, scope, userID); err != nil {
			t.Fatal(err)
		}
		var rows int
		if err := e.pool.QueryRow(ctx, "select count(*) from jira_user_connections where user_id = $1", userID).Scan(&rows); err != nil || rows != 0 {
			t.Fatalf("revoke left %d rows (%v)", rows, err)
		}
		if err := restore(userID); err != nil {
			t.Fatal(err)
		}
		if st := e.status(t, session); st["connected"] != false {
			t.Fatalf("restore revived the connection: %v", st)
		}
	}
}

// fakeJiraSearch answers /search/jql: "key in (...)" by echoing the keys with
// a summary carrying a control character, and two JQL words by failing.
func fakeJiraSearch(r plugin.FetchRequest) (*plugin.FetchResponse, error) {
	var req struct {
		JQL  string `json:"jql"`
		Next string `json:"nextPageToken"`
	}
	_ = json.Unmarshal(r.Body, &req)
	switch req.JQL {
	case "key in (PAGE-1,PAGE-2)":
		if req.Next == "" {
			return &plugin.FetchResponse{Status: 200, Body: []byte(`{"issues":[{"key":"PAGE-1","fields":{"summary":"First page"}}],"nextPageToken":"page-2"}`)}, nil
		}
		return &plugin.FetchResponse{Status: 200, Body: []byte(`{"issues":[{"key":"PAGE-2","fields":{"summary":"Second page"}}]}`)}, nil
	case "rate":
		return &plugin.FetchResponse{Status: 429, Headers: map[string]string{"retry-after": "7"}, Body: []byte("UPSTREAM-SECRET")}, nil
	case "boom":
		return &plugin.FetchResponse{Status: 500, Body: []byte("UPSTREAM-SECRET")}, nil
	case "expired":
		return &plugin.FetchResponse{Status: 401, Body: []byte("UPSTREAM-SECRET")}, nil
	case "forbidden":
		return &plugin.FetchResponse{Status: 403, Body: []byte("UPSTREAM-SECRET")}, nil
	}
	if strings.Contains(req.JQL, "GONE") || strings.Contains(req.JQL, "DENY") || strings.Contains(req.JQL, "SLOW") {
		return &plugin.FetchResponse{Status: 400, Body: []byte("UPSTREAM-SECRET")}, nil
	}
	summaries := map[string]string{"ABC-7": "a\u202eb c\u200bd", "ABC-8": "\u200b\u2028"}
	if r.Headers["Authorization"] != "Bearer at" {
		return &plugin.FetchResponse{Status: 401}, nil
	}
	type issue struct {
		Key    string            `json:"key"`
		Fields map[string]string `json:"fields"`
	}
	var issues []issue
	var next string
	if inner, ok := strings.CutPrefix(req.JQL, "key in ("); ok {
		for _, k := range strings.Split(strings.TrimSuffix(inner, ")"), ",") {
			if sum, ok := summaries[k]; ok {
				issues = append(issues, issue{k, map[string]string{"summary": sum}})
				continue
			}
			issues = append(issues, issue{k, map[string]string{"summary": "Fix\u0007 " + k + strings.Repeat("x", 250)}})
		}
	} else {
		next = "page-2"
		issues = []issue{{"ABC-1", map[string]string{"summary": "First"}}}
	}
	body, _ := json.Marshal(map[string]any{"issues": issues, "nextPageToken": next})
	return &plugin.FetchResponse{Status: 200, Body: body}, nil
}

// jiraRoom connects ada, gives her a poker room, and puts bob in its space.
func (e *jiraEnv) jiraRoom(t *testing.T) (ada, bob *http.Cookie, sessionID string) {
	t.Helper()
	ada, _ = e.member(t, "ada")
	bob, _ = e.member(t, "bob")
	flow, state := e.start(t, ada)
	if resp := e.callback(t, "code=c&state="+url.QueryEscape(state), ada, flow); resp.StatusCode != http.StatusFound {
		t.Fatalf("connect: %d", resp.StatusCode)
	}
	resp, sp := createSpace(t, e.srv, "Jira Room "+randomSlugSuffix(t), ada)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("space: %d %v", resp.StatusCode, sp)
	}
	slug := sp["slug"].(string)
	passcode, _ := sp["passcode"].(string)
	if resp := joinSpace(t, e.srv, slug, bob, passcode); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("bob join: %d", resp.StatusCode)
	}
	resp, s := createSession(t, e.srv, slug, "poker", "Sprint", ada)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("session: %d %v", resp.StatusCode, s)
	}
	return ada, bob, s["id"].(string)
}

func (e *jiraEnv) searchBinding(t *testing.T, sessionID string, user *http.Cookie) string {
	t.Helper()
	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+sessionID+"/jira/search", `{"jql":"project = ABC"}`, user)
	binding, ok := body["siteBinding"].(string)
	if resp.StatusCode != http.StatusOK || !ok || binding == "" || strings.Contains(binding, jiraSite) {
		t.Fatalf("search binding: %d %v", resp.StatusCode, body)
	}
	return binding
}

func boundImport(body, binding string) string {
	return strings.TrimSuffix(body, "}") + `,"siteBinding":"` + binding + `"}`
}

func TestJiraSearchAndImport(t *testing.T) {
	e := newJiraEnv(t)
	ada, bob, id := e.jiraRoom(t)
	base := "/api/sessions/" + id + "/jira/"

	resp, body := doJSON(t, e.srv, "POST", base+"search", `{"jql":"project = ABC"}`, ada)
	if resp.StatusCode != http.StatusOK || body["nextPageToken"] != "page-2" {
		t.Fatalf("search: %d %v", resp.StatusCode, body)
	}
	if resp, _ := doJSON(t, e.srv, "POST", base+"search", `{"jql":"project = ABC"}`, bob); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-facilitator search: %d", resp.StatusCode)
	}
	if resp, _ := doJSON(t, e.srv, "POST", base+"search", `{"jql":"`+strings.Repeat("a", 1025)+`"}`, ada); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("oversized JQL: %d", resp.StatusCode)
	}
	if resp, _ := doJSON(t, e.srv, "POST", base+"import", `{"keys":["abc-1"]}`, ada); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("malformed key: %d", resp.StatusCode)
	}

	binding := fmt.Sprint(body["siteBinding"])
	// Duplicates collapse; a client-sent title is ignored for Jira's own.
	resp, body = doJSON(t, e.srv, "POST", base+"import", boundImport(`{"keys":["ABC-1","ABC-1","AB_C-22"],"titles":["evil"],"title":"evil"}`, binding), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(2) {
		t.Fatalf("import: %d %v", resp.StatusCode, body)
	}
	resp, body = doJSON(t, e.srv, "POST", base+"import", boundImport(`{"keys":["ABC-1"]}`, binding), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(0) || len(body["skipped"].([]any)) != 1 {
		t.Fatalf("re-import: %d %v", resp.StatusCode, body)
	}
	rows, err := e.pool.Query(context.Background(), "select ref, title from stories where session_id = $1 order by position", id)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for rows.Next() {
		var ref, title string
		_ = rows.Scan(&ref, &title)
		if strings.ContainsRune(title, 7) || len([]rune(title)) != 200 || !strings.HasPrefix(title, "Fix "+ref) {
			t.Errorf("title for %s = %q", ref, title)
		}
		got = append(got, ref)
	}
	if strings.Join(got, ",") != "ABC-1,AB_C-22" {
		t.Fatalf("stories = %v", got)
	}

	// Upstream failures: status only, never the body.
	for jql, want := range map[string]int{"rate": 429, "boom": 502, "expired": 401, "forbidden": 409} {
		req, _ := http.NewRequest("POST", e.srv.URL+base+"search", strings.NewReader(`{"jql":"`+jql+`"}`))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(ada)
		resp, err := e.srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != want || strings.Contains(string(raw), "UPSTREAM-SECRET") {
			t.Errorf("%s: %d %s", jql, resp.StatusCode, raw)
		}
		if jql == "rate" && resp.Header.Get("Retry-After") != "7" {
			t.Errorf("Retry-After = %q", resp.Header.Get("Retry-After"))
		}
	}
}

func TestJiraImportRefusesChangedSite(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	base := "/api/sessions/" + id + "/jira/"
	sitePath := "/api/orgs/" + store.DefaultOrgSlug + "/jira/connection/site"

	resp, search := doJSON(t, e.srv, "POST", base+"search", `{"jql":"project = ABC"}`, ada)
	if resp.StatusCode != http.StatusOK || fmt.Sprint(search["issues"]) != "[map[key:ABC-1 summary:First]]" {
		t.Fatalf("initial search: %d %v", resp.StatusCode, search)
	}
	if _, err := e.pool.Exec(context.Background(), `update jira_user_connections set sites = sites || $1::jsonb where cloud_id = $2`,
		`[{"id":"`+jiraOtherSite+`","name":"Other","url":"https://other.atlassian.net"}]`, jiraSite); err != nil {
		t.Fatal(err)
	}
	if resp, body := doJSON(t, e.srv, "PUT", sitePath, `{"cloudId":"`+jiraOtherSite+`"}`, ada); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("choose other site: %d %v", resp.StatusCode, body)
	}
	request := `{"keys":["ABC-1"],"siteBinding":"` + fmt.Sprint(search["siteBinding"]) + `"}`
	before := *e.calls
	resp, body := doJSON(t, e.srv, "POST", base+"import", request, ada)
	if resp.StatusCode != http.StatusConflict || body["siteChanged"] != true || *e.calls != before {
		t.Fatalf("stale selection: %d %v, %d upstream calls", resp.StatusCode, body, *e.calls-before)
	}
	if resp, _ := doJSON(t, e.srv, "POST", base+"import", `{"keys":["ABC-1"]}`, ada); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("unbound selection: %d", resp.StatusCode)
	}
	resp, body = doJSON(t, e.srv, "POST", base+"search", `{"jql":"project = ABC","nextPageToken":"page-2","siteBinding":"`+fmt.Sprint(search["siteBinding"])+`"}`, ada)
	if resp.StatusCode != http.StatusConflict || body["siteChanged"] != true || *e.calls != before {
		t.Fatalf("stale pagination: %d %v, %d upstream calls", resp.StatusCode, body, *e.calls-before)
	}
	resp, search = doJSON(t, e.srv, "POST", base+"search", `{"jql":"project = ABC"}`, ada)
	if resp.StatusCode != http.StatusOK || fmt.Sprint(search["issues"]) != "[map[key:ABC-1 summary:Other site]]" {
		t.Fatalf("new search: %d %v", resp.StatusCode, search)
	}
	request = `{"keys":["ABC-1"],"siteBinding":"` + fmt.Sprint(search["siteBinding"]) + `"}`
	resp, body = doJSON(t, e.srv, "POST", base+"import", request, ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(1) {
		t.Fatalf("new selection: %d %v", resp.StatusCode, body)
	}
	var title string
	if err := e.pool.QueryRow(context.Background(), "select title from stories where session_id = $1", id).Scan(&title); err != nil || title != "Other site" {
		t.Fatalf("imported title %q: %v", title, err)
	}
}

func TestJiraKeyLookupContinuesShortPage(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/jira/search", `{"keys":["PAGE-1","PAGE-2"]}`, ada)
	if resp.StatusCode != http.StatusOK || fmt.Sprint(body["missing"]) != "[]" || len(body["issues"].([]any)) != 2 {
		t.Fatalf("paginated lookup: %d %v", resp.StatusCode, body)
	}
}

func TestJiraKeyLookupSharesDeadlineWithFallback(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	old := jira.FetchDeadline
	jira.FetchDeadline = 120 * time.Millisecond
	t.Cleanup(func() { jira.FetchDeadline = old })

	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/jira/search", `{"keys":["BUDGET-1"]}`, ada)
	if resp.StatusCode != http.StatusGatewayTimeout {
		t.Fatalf("bulk and fallback exceeded the deadline: %d %v", resp.StatusCode, body)
	}
}

func TestJiraImportLimitIsAllOrNothing(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	binding := e.searchBinding(t, id, ada)
	if _, err := e.pool.Exec(context.Background(), `insert into stories (session_id, title, position)
		select $1, 'filler', g from generate_series(1, $2) g`, id, Limits{}.withDefaults().StoriesPerSession-1); err != nil {
		t.Fatal(err)
	}
	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/jira/import", boundImport(`{"keys":["ABC-1","ABC-2"]}`, binding), ada)
	if resp.StatusCode != http.StatusConflict || body["fit"] != float64(1) {
		t.Fatalf("over the limit: %d %v", resp.StatusCode, body)
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), "select count(*) from stories where session_id = $1 and ref <> ''", id).Scan(&n)
	if n != 0 {
		t.Fatalf("a refused import added %d stories", n)
	}
}

// The org is the room's, and the connection is the caller's in that org: a
// room in another org, a room of another kind, and a connection with no site
// chosen all stop before Atlassian.
func TestJiraRoomOrgKindAndSite(t *testing.T) {
	e := newJiraEnv(t)
	ctx := context.Background()
	ada, _, id := e.jiraRoom(t)
	path := "/api/sessions/" + id + "/jira/search"

	if _, err := e.pool.Exec(ctx, "update jira_user_connections set cloud_id = null"); err != nil {
		t.Fatal(err)
	}
	before := *e.calls
	if resp, _ := doJSON(t, e.srv, "POST", path, `{"jql":"x"}`, ada); resp.StatusCode != http.StatusConflict || *e.calls != before {
		t.Fatalf("no site: %d, %d upstream calls", resp.StatusCode, *e.calls-before)
	}

	other := newOrg(t, e.pool, "jira-other-"+randomSlugSuffix(t))
	var adaID string
	_ = e.pool.QueryRow(ctx, "select facilitator_id::text from sessions where id = $1", id).Scan(&adaID)
	if err := (&store.Orgs{Pool: e.pool}).AddMember(ctx, other, adaID, store.OrgRoleMember); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, "update spaces set org_id = $2 where id = (select space_id from sessions where id = $1)", id, other); err != nil {
		t.Fatal(err)
	}
	if resp, _ := doJSON(t, e.srv, "POST", path, `{"jql":"x"}`, ada); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("room in an org with no connection: %d", resp.StatusCode)
	}

	if _, err := e.pool.Exec(ctx, "update sessions set kind = 'standup' where id = $1", id); err != nil {
		t.Fatal(err)
	}
	if resp, _ := doJSON(t, e.srv, "POST", path, `{"jql":"x"}`, ada); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("non-poker room: %d", resp.StatusCode)
	}
	if *e.calls != before {
		t.Fatalf("Atlassian was called %d times", *e.calls-before)
	}
}

// One unreadable key does not sink the batch: the rest are read one by one,
// and the missing ones are named. Titles lose format characters, and a ref
// already queued in another case is skipped.
func TestJiraImportMissingKeysTitlesAndCase(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	binding := e.searchBinding(t, id, ada)
	ctx := context.Background()
	base := "/api/sessions/" + id + "/jira/"

	resp, body := doJSON(t, e.srv, "POST", base+"search", `{"keys":["ABC-3","GONE-1"]}`, ada)
	if resp.StatusCode != http.StatusOK || fmt.Sprint(body["missing"]) != "[GONE-1]" || len(body["issues"].([]any)) != 1 {
		t.Fatalf("search by keys: %d %v", resp.StatusCode, body)
	}
	if _, err := e.pool.Exec(ctx, "insert into stories (session_id, title, ref, position) values ($1, 'manual', 'abc-9', 1)", id); err != nil {
		t.Fatal(err)
	}
	resp, body = doJSON(t, e.srv, "POST", base+"import", boundImport(`{"keys":["ABC-3","GONE-1","ABC-9"]}`, binding), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(1) || fmt.Sprint(body["missing"]) != "[GONE-1]" || fmt.Sprint(body["skipped"]) != "[ABC-9]" {
		t.Fatalf("import with a missing key: %d %v", resp.StatusCode, body)
	}
	resp, body = doJSON(t, e.srv, "POST", base+"import", boundImport(`{"keys":["ABC-7","ABC-8"]}`, binding), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(2) {
		t.Fatalf("import: %d %v", resp.StatusCode, body)
	}
	for ref, want := range map[string]string{"ABC-3": "Single ABC-3", "ABC-7": "ab cd", "ABC-8": "ABC-8"} {
		var title string
		if err := e.pool.QueryRow(ctx, "select title from stories where session_id = $1 and ref = $2", id, ref).Scan(&title); err != nil || title != want {
			t.Errorf("%s title = %q (%v), want %q", ref, title, err, want)
		}
	}
}

func TestJiraFallbackImportsMovedKeyOnce(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	fakeJira.Lock()
	fakeJira.moved["OLD-1"] = "NEW-1"
	fakeJira.Unlock()
	binding := e.searchBinding(t, id, ada)
	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/jira/import",
		boundImport(`{"keys":["OLD-1","NEW-1","GONE-1"]}`, binding), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(1) || fmt.Sprint(body["missing"]) != "[GONE-1]" {
		t.Fatalf("expected one canonical issue and only GONE-1 missing, got %d %v", resp.StatusCode, body)
	}
}

// A single unknown key is reported missing, not refused; a site-wide 403 in
// the fallback is an access change, not every key missing; and a fallback
// that outlives its deadline imports nothing.
func TestJiraFetchFallbackEdges(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	binding := e.searchBinding(t, id, ada)
	base := "/api/sessions/" + id + "/jira/"
	for _, path := range []string{"search", "import"} {
		resp, body := doJSON(t, e.srv, "POST", base+path, boundImport(`{"keys":["GONE-1"]}`, binding), ada)
		if resp.StatusCode != http.StatusOK || fmt.Sprint(body["missing"]) != "[GONE-1]" {
			t.Errorf("%s one unknown key: %d %v", path, resp.StatusCode, body)
		}
	}
	resp, body := doJSON(t, e.srv, "POST", base+"import", boundImport(`{"keys":["ABC-1","DENY-1"]}`, binding), ada)
	if resp.StatusCode != http.StatusConflict || body["accessChanged"] != true {
		t.Errorf("403 in the fallback: %d %v", resp.StatusCode, body)
	}
	old := jira.FetchDeadline
	jira.FetchDeadline = 50 * time.Millisecond
	t.Cleanup(func() { jira.FetchDeadline = old })
	if resp, _ := doJSON(t, e.srv, "POST", base+"import", boundImport(`{"keys":["ABC-1","SLOW-1"]}`, binding), ada); resp.StatusCode != http.StatusGatewayTimeout {
		t.Errorf("slow fallback: %d", resp.StatusCode)
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), "select count(*) from stories where session_id = $1", id).Scan(&n)
	if n != 0 {
		t.Fatalf("refused imports added %d stories", n)
	}
}

// An import that only skips answers 200, names the skipped keys, and sends
// the room nothing.
func TestJiraSkipOnlyImportDoesNotBroadcast(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	binding := e.searchBinding(t, id, ada)
	path := "/api/sessions/" + id + "/jira/import"
	if resp, _ := doJSON(t, e.srv, "POST", path, boundImport(`{"keys":["ABC-1"]}`, binding), ada); resp.StatusCode != http.StatusOK {
		t.Fatalf("first import: %d", resp.StatusCode)
	}
	// Every broadcast also notifies the other replicas; listen for that.
	conn, err := e.pool.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err := conn.Exec(context.Background(), "listen "+notifyChannel); err != nil {
		t.Fatal(err)
	}
	heard := func() bool {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		for {
			n, err := conn.Conn().WaitForNotification(ctx)
			if err != nil {
				return false
			}
			if strings.HasSuffix(n.Payload, " "+id) {
				return true
			}
		}
	}
	resp, body := doJSON(t, e.srv, "POST", path, boundImport(`{"keys":["ABC-1"]}`, binding), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(0) || fmt.Sprint(body["skipped"]) != "[ABC-1]" {
		t.Fatalf("skip-only import: %d %v", resp.StatusCode, body)
	}
	if heard() {
		t.Fatal("a skip-only import broadcast")
	}
	// The control: a real import is heard.
	if resp, _ := doJSON(t, e.srv, "POST", path, boundImport(`{"keys":["ABC-2"]}`, binding), ada); resp.StatusCode != http.StatusOK || !heard() {
		t.Fatalf("a real import was not heard: %d", resp.StatusCode)
	}
}

// Connect asks for the write tier only when told to, refuses any other tier,
// and the status reports a write-capable grant from the stored scopes.
func TestJiraConnectWriteTierAndCanWrite(t *testing.T) {
	e := newJiraEnv(t)
	session, _, id := e.jiraRoom(t)
	base := "/api/orgs/" + store.DefaultOrgSlug + "/jira/connect"
	for _, bad := range []string{"admin", "WRITE", "write%20delete"} {
		if resp, _ := doJSON(t, e.srv, "POST", base+"?tier="+bad, "", session); resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("tier %q: %d", bad, resp.StatusCode)
		}
	}

	const writeScopes = "read:jira-work write:issue:jira offline_access"
	for _, c := range []struct {
		name, tier, scopes string
		want               bool
	}{
		{"classic write", "write", writeScopes + " write:jira-work", false},
		{"delete", "write", writeScopes + " delete:issue:jira", false},
		{"missing read", "write", "write:issue:jira", false},
		{"granular write", "write", writeScopes, true},
		{"read with extra scope", "", writeScopes, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			var flow *http.Cookie
			var state string
			if c.tier == "" {
				flow, state = e.start(t, session)
			} else {
				resp, body := doJSON(t, e.srv, "POST", base+"?tier="+c.tier, "", session)
				if resp.StatusCode != http.StatusOK {
					t.Fatalf("write tier: %d %v", resp.StatusCode, body)
				}
				u, _ := url.Parse(body["url"].(string))
				state = u.Query().Get("state")
				if got := u.Query().Get("scope"); got != writeScopes {
					t.Fatalf("write tier scope = %q", got)
				}
				for _, cookie := range resp.Cookies() {
					if cookie.Name == jiraFlowCookie {
						flow = cookie
					}
				}
			}
			query := url.Values{"code": {"scope:" + c.scopes}, "state": {state}, "tier": {"write"}}
			if resp := e.callback(t, query.Encode(), session, flow); resp.StatusCode != http.StatusFound {
				t.Fatalf("callback: %d", resp.StatusCode)
			}
			if st := e.status(t, session); st["connected"] != true || st["canWrite"] != c.want {
				t.Fatalf("connection status: %v", st)
			}
		})
	}
	binding := e.searchBinding(t, id, session)
	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/jira/import", boundImport(`{"keys":["ABC-1"]}`, binding), session)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(1) {
		t.Fatalf("read-tier import: %d %v", resp.StatusCode, body)
	}
}

// Declining the write consent at Atlassian leaves the read connection as it
// was, and makes no call to Atlassian.
func TestJiraDeclinedWriteConsentKeepsConnection(t *testing.T) {
	e := newJiraEnv(t)
	session, _ := e.member(t, "ada")
	flow, state := e.start(t, session)
	e.callback(t, "code=c&state="+url.QueryEscape(state), session, flow)
	before := e.status(t, session)
	if before["connected"] != true {
		t.Fatalf("not connected: %v", before)
	}

	resp, body := doJSON(t, e.srv, "POST", "/api/orgs/"+store.DefaultOrgSlug+"/jira/connect?tier=write", "", session)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("write tier: %d", resp.StatusCode)
	}
	var wflow *http.Cookie
	for _, c := range resp.Cookies() {
		if c.Name == jiraFlowCookie {
			wflow = c
		}
	}
	u, _ := url.Parse(body["url"].(string))
	e.mu.Lock()
	calls := *e.calls
	e.mu.Unlock()
	r := e.callback(t, "error=access_denied&state="+url.QueryEscape(u.Query().Get("state")), session, wflow)
	if r.StatusCode != http.StatusFound || r.Header.Get("Location") != "/profile" {
		t.Fatalf("declined: %d %v", r.StatusCode, r.Header)
	}
	e.mu.Lock()
	after := *e.calls
	e.mu.Unlock()
	if after != calls {
		t.Fatalf("declined consent called Atlassian %d times", after-calls)
	}
	if st := e.status(t, session); fmt.Sprint(st) != fmt.Sprint(before) {
		t.Fatalf("connection changed: %v -> %v", before, st)
	}
}
