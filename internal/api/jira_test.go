package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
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

// fakeAtlassian answers the token endpoint and accessible-resources.
func fakeAtlassian(calls *int, mu *sync.Mutex) jira.Fetch {
	return func(_ context.Context, r plugin.FetchRequest) (*plugin.FetchResponse, error) {
		mu.Lock()
		*calls++
		mu.Unlock()
		if strings.HasSuffix(r.URL, "/oauth/token") {
			return &plugin.FetchResponse{Status: 200, Headers: map[string]string{"Content-Type": "application/json"},
				Body: []byte(`{"access_token":"at","refresh_token":"rt","expires_in":3600,"token_type":"Bearer"}`)}, nil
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
	pool := testPool(t)
	cipher, err := plugin.NewCipher("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
	if err != nil {
		t.Fatal(err)
	}
	e := &jiraEnv{idp: newFakeIdP(t), calls: new(int), mu: &sync.Mutex{}, clock: new(time.Time), pool: pool}
	*e.clock = time.Now()
	e.srv = testServerWith(t, pool, Options{
		AllowedOrigin: "http://example.test",
		AuthMode:      ModeOIDC,
		OIDC:          auth.New(auth.Config{Issuer: e.idp.URL, ClientID: "parley-test", RedirectURL: "http://example.test/auth/callback"}),
		Plugins:       &plugin.Store{Pool: pool, Cipher: cipher},
		JiraOAuth:     jira.Config{ClientID: "cid", ClientSecret: "cs", Fetch: fakeAtlassian(e.calls, e.mu)},
		Now:           func() time.Time { return *e.clock },
	})
	return e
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
		u.Query().Get("redirect_uri") != "http://example.test/auth/jira/callback" {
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
