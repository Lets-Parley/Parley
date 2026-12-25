package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// auditRecords reads what the org's audit log holds for one action.
func auditRecords(t *testing.T, pool *pgxpool.Pool, action string) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(),
		`select coalesce(detail, '') from org_audit_log where action = $1 order by id`, action)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	details := []string{}
	for rows.Next() {
		var detail string
		if err := rows.Scan(&detail); err != nil {
			t.Fatal(err)
		}
		details = append(details, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return details
}

// installPlugin records an install in the default org — the org every room
// these tests open belongs to.
func installPlugin(t *testing.T, pool *pgxpool.Pool, name string, enabled bool) {
	t.Helper()
	installPluginInOrg(t, pool, defaultOrgID(t, pool), name, enabled)
}

// installPluginInOrg records an install against a named org. An install
// belongs to an org since 0034, and which org is the whole of what separates
// one tenant's plugins from another's.
func installPluginInOrg(t *testing.T, pool *pgxpool.Pool, orgID, name string, enabled bool) {
	t.Helper()
	if _, err := pool.Exec(context.Background(),
		`insert into plugin_installs (org_id, name, version, enabled, kv_quota_bytes)
		 values ($1, $2, '1.0.0', $3, 1024)`,
		orgID, name, enabled); err != nil {
		t.Fatal(err)
	}
}

func defaultOrgID(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		"select id from orgs where slug = $1", store.DefaultOrgSlug).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// The plugin never holds a credential: the action arrives on the user's own
// cookie, is authorized as that user, and the log records which surface
// proposed it.
func TestAPluginMediatedActionIsRecordedWithThePluginAsTheRoute(t *testing.T) {
	srv, pool, plugins, host := hostServer(t)

	dana := signup(t, srv, "Dana")
	createSpace(t, srv, "Alpha Squad", dana)
	sess, name := newPluginRoom(t, srv, plugins, host, "alpha-squad", dana)

	logs := captureDefaultJSON(t)
	// Postgres accepts a uuid in any case, so the id in the URL need not match
	// the stored one byte for byte; neither form may reach the record.
	for i, id := range []string{sess, strings.ToUpper(sess)} {
		req, err := http.NewRequest("POST", srv.URL+"/api/sessions/"+id+"/actions/poke", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(pluginRouteHeader, name)
		req.AddCookie(dana)
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			t.Fatalf("poke through a plugin panel (%s): got %d", id, resp.StatusCode)
		}

		records := auditRecords(t, pool, "plugin.action")
		if len(records) != i+1 {
			t.Fatalf("audit records for a plugin action: got %d, want %d (%v)", len(records), i+1, records)
		}
		for _, rec := range records {
			if !strings.HasPrefix(rec, name+" ") {
				t.Fatalf("the record does not name the plugin as the route: %q", rec)
			}
			if !strings.Contains(rec, "/actions/poke") {
				t.Fatalf("the record does not say what was done: %q", rec)
			}
			// Org admins read this log, and custody is management without access.
			if strings.Contains(strings.ToLower(rec), sess) {
				t.Fatalf("the record names the session: %q", rec)
			}
		}
		// Only the security-event line is held to this; other log lines (a
		// broadcast failing as the test tears down) legitimately name rooms.
		seen := false
		for _, line := range strings.Split(logs.String(), "\n") {
			if !strings.Contains(line, `"msg":"security event"`) || !strings.Contains(line, "plugin.action") {
				continue
			}
			seen = true
			if strings.Contains(strings.ToLower(line), sess) {
				t.Fatalf("the security event names the session: %s", line)
			}
		}
		if !seen {
			t.Fatalf("no plugin.action security event was logged: %s", logs.String())
		}
	}
}

// The record has to say who did it. Attribution is the whole point of the log:
// a record that names the plugin but the wrong person is worse than no record,
// because it reads as evidence. The existing coverage only ever went red on a
// foreign-key violation, so "always attribute to the org's first member" would
// have passed it — this reads actor_id back and compares it to the account
// whose cookie made the call.
func TestAPluginActionIsAttributedToTheActingUser(t *testing.T) {
	srv, pool, plugins, host := hostServer(t)

	// The facilitator opens the room; a plain member takes the action. An
	// attribution bug does not invent a random id — it pins the record to some
	// other principal in scope, and the facilitator is the one in scope here,
	// so actor and facilitator have to be different people for the assertion
	// to mean anything.
	fay := signup(t, srv, "Fay")
	_, sp := createSpace(t, srv, "Alpha Squad", fay)
	slug, code := sp["slug"].(string), sp["passcode"].(string)
	mel, melID := signupWithID(t, srv, "Mel")
	if resp := joinSpace(t, srv, slug, mel, code); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("join: %d", resp.StatusCode)
	}
	sess, name := newPluginRoom(t, srv, plugins, host, slug, fay)

	req, _ := http.NewRequest("POST", srv.URL+"/api/sessions/"+sess+"/actions/poke", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(pluginRouteHeader, name)
	req.AddCookie(mel)
	voted, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	voted.Body.Close()
	if voted.StatusCode < 200 || voted.StatusCode >= 300 {
		t.Fatalf("poke through a plugin panel: got %d", voted.StatusCode)
	}

	var actor, orgSlug string
	if err := pool.QueryRow(context.Background(),
		`select coalesce(actor_id::text, ''), org_slug from org_audit_log where action = 'plugin.action'`).
		Scan(&actor, &orgSlug); err != nil {
		t.Fatal(err)
	}
	if actor != melID {
		t.Fatalf("the plugin action was attributed to %q, want the acting user %q", actor, melID)
	}
	if orgSlug != store.DefaultOrgSlug {
		t.Fatalf("the record landed in org %q, want the room's own org %q", orgSlug, store.DefaultOrgSlug)
	}
}

// An install belongs to an org. Without the org predicate a plugin installed
// by any tenant on the instance satisfies the check for an action in every
// other tenant's room — the same class of hole as the panel list, and it puts
// a foreign plugin's name into this org's log.
func TestAPluginInstalledInAnotherOrgDoesNotSatisfyTheAuditCheck(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	ctx := context.Background()

	otherSlug := "other-" + randomSlugSuffix(t)
	var otherOrg string
	if err := pool.QueryRow(ctx,
		"insert into orgs (slug, name, claim_value) values ($1, 'Other', $1) returning id",
		otherSlug).Scan(&otherOrg); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), "delete from orgs where id = $1", otherOrg) })
	// Installed in org B and nowhere else. The room below is in org A.
	installPluginInOrg(t, pool, otherOrg, "theirs", true)

	dana := signup(t, srv, "Dana")
	createSpace(t, srv, "Alpha Squad", dana)
	sess := newPokerSession(t, srv, dana)

	req, _ := http.NewRequest("POST", srv.URL+"/api/sessions/"+sess+"/actions/reveal", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(pluginRouteHeader, "theirs")
	req.AddCookie(dana)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	// Another org's install provides nothing in this org's rooms.
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("reveal naming another org's plugin: got %d, want 403", resp.StatusCode)
	}

	if records := auditRecords(t, pool, "plugin.action"); len(records) != 0 {
		t.Fatalf("another org's install satisfied this org's audit check: %v", records)
	}
}

// A request header is user input. An unchecked one would let any visitor write
// arbitrary text into the org's audit log.
func TestAnActionNamingAPluginThisInstanceDoesNotRunIsNotRecorded(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})

	dana := signup(t, srv, "Dana")
	createSpace(t, srv, "Alpha Squad", dana)
	sess := newPokerSession(t, srv, dana)

	for _, claimed := range []string{"never-installed", "<script>alert(1)</script>"} {
		req, _ := http.NewRequest("POST", srv.URL+"/api/sessions/"+sess+"/actions/reveal", strings.NewReader("{}"))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(pluginRouteHeader, claimed)
		req.AddCookie(dana)
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		// A name no install here answers to provides no room at all.
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("reveal claiming plugin %q: got %d, want 403", claimed, resp.StatusCode)
		}
	}

	if records := auditRecords(t, pool, "plugin.action"); len(records) != 0 {
		t.Fatalf("an uninstalled plugin name was written to the audit log: %v", records)
	}
}

// A refused action is not an action.
func TestARefusedPluginActionIsNotRecorded(t *testing.T) {
	srv, pool, plugins, host := hostServer(t)

	dana := signup(t, srv, "Dana")
	createSpace(t, srv, "Alpha Squad", dana)
	sess, name := newPluginRoom(t, srv, plugins, host, "alpha-squad", dana)

	// No such action: the dispatcher answers 404 and nothing happened.
	req, _ := http.NewRequest("POST", srv.URL+"/api/sessions/"+sess+"/actions/no-such-action", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(pluginRouteHeader, name)
	req.AddCookie(dana)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	// The exact status, not merely "not 2xx": an unrelated 500 would satisfy
	// "refused" while telling us nothing about the dispatcher, and would keep
	// this test green through a regression it exists to catch.
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("an unknown action: got %d, want 404", resp.StatusCode)
	}

	if records := auditRecords(t, pool, "plugin.action"); len(records) != 0 {
		t.Fatalf("a refused action was recorded: %v", records)
	}
}

// The header authorizes nothing. It is a label on a request the user's own
// session already had the right to make, so it must not turn a refusal into
// a success for anyone.
func TestThePluginRouteHeaderGrantsNothing(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	installPlugin(t, pool, "retro", true)

	dana := signup(t, srv, "Dana")
	createSpace(t, srv, "Alpha Squad", dana)
	sess := newPokerSession(t, srv, dana)
	// A stranger: a member of nothing, so the session gate refuses them.
	mallory := signup(t, srv, "Mallory")

	req, _ := http.NewRequest("POST", srv.URL+"/api/sessions/"+sess+"/actions/reveal", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(pluginRouteHeader, "retro")
	req.AddCookie(mallory)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	// 404 exactly. requireSessionMember does not disclose that the room
	// exists, and "not 2xx" would pass on a 500 that proves nothing about the
	// gate.
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("the session gate on a stranger: got %d, want 404", resp.StatusCode)
	}
	if records := auditRecords(t, pool, "plugin.action"); len(records) != 0 {
		t.Fatalf("a refused stranger produced an audit record: %v", records)
	}
}

// A plugin frame's action reaches only the plugin's own rooms. The consent
// screen promises a plugin cannot touch a built-in room, and the
// header is how the server knows a frame proposed the action, so a room the
// named install does not provide refuses it before any kind action runs.
func TestAPluginFramesActionIsRefusedOutsideItsOwnRooms(t *testing.T) {
	srv, pool, plugins, host := hostServer(t)

	dana := signup(t, srv, "Dana")
	createSpace(t, srv, "Alpha Squad", dana)
	// A real, enabled install in this org, providing a room of its own.
	_, name := newPluginRoom(t, srv, plugins, host, "alpha-squad", dana)
	poker := newPokerSession(t, srv, dana)
	resp, body := createSession(t, srv, "alpha-squad", "standup", "Daily", dana)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create standup: got %d (%v)", resp.StatusCode, body)
	}
	standup := body["id"].(string)
	resp, body = createSession(t, srv, "alpha-squad", "core.retro", "Board", dana)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create retro: got %d (%v)", resp.StatusCode, body)
	}
	retro := body["id"].(string)

	for _, c := range []struct{ method, path string }{
		{"POST", "/api/sessions/" + poker + "/actions/reveal"},
		{"POST", "/api/sessions/" + standup + "/actions/start"},
		{"POST", "/api/sessions/" + retro + "/actions/reveal"},
	} {
		req, _ := http.NewRequest(c.method, srv.URL+c.path, strings.NewReader("{}"))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(pluginRouteHeader, name)
		req.AddCookie(dana)
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("a plugin frame's %s %s: got %d, want 403", c.method, c.path, resp.StatusCode)
		}
	}
	// The control: the same user's own click, without the header, is allowed.
	if resp, body := doJSON(t, srv, "POST", "/api/sessions/"+poker+"/actions/reveal", "{}", dana); resp.StatusCode < 200 || resp.StatusCode >= 300 {
		t.Fatalf("the facilitator's own reveal: got %d (%v)", resp.StatusCode, body)
	}
	if records := auditRecords(t, pool, "plugin.action"); len(records) != 0 {
		t.Fatalf("a refused frame action was recorded: %v", records)
	}
}

// newPluginRoom opens a room in the space at slug running a ceremony a fresh
// install provides, with one action, "poke", that succeeds. It hands back the
// room's id and the install's name.
func newPluginRoom(t *testing.T, srv *httptest.Server, plugins *plugin.Store, host *plugin.Host, slug string, cookie *http.Cookie) (string, string) {
	t.Helper()
	kind := "retro" + randomKindSuffix(t)
	in := installCeremony(t, plugins, defaultOrg(t, plugins.Pool), newPluginName(t), kind)
	st, err := plugins.State(context.Background(), in.ID)
	if err != nil {
		t.Fatal(err)
	}
	k := host.PluginKind(st, plugin.KindDef{Kind: kind, Display: "Retrospective"})
	k.State = func(context.Context, *pgxpool.Pool, store.Session) (any, error) { return map[string]any{}, nil }
	k.Actions = map[string]session.Action{"poke": {Verb: http.MethodPost,
		Do: func(w http.ResponseWriter, _ *http.Request, _ session.ActionCtx) { w.WriteHeader(http.StatusNoContent) }}}
	_ = host.Kinds.Unregister(kind)
	if err := host.Kinds.Register(k); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = host.Kinds.Unregister(kind) })
	resp, body := createSession(t, srv, slug, kind, "Retro", cookie)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create plugin room: got %d (%v)", resp.StatusCode, body)
	}
	return body["id"].(string), in.Name
}

// newPokerSession opens a room and hands back its id.
func newPokerSession(t *testing.T, srv *httptest.Server, cookie *http.Cookie) string {
	t.Helper()
	resp, body := createSession(t, srv, "alpha-squad", "poker", "Sprint 12", cookie)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create session: got %d (%v)", resp.StatusCode, body)
	}
	id, _ := body["id"].(string)
	if id == "" {
		t.Fatalf("create session returned no id: %v", body)
	}
	return id
}
