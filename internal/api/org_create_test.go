package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/auth"
	"github.com/lets-parley/parley/internal/dbtest"
	"github.com/lets-parley/parley/internal/store"
)

// operatorSignIn signs a fresh subject in on an OIDC server and makes it an
// admin of the default org, the instance operator.
func operatorSignIn(t *testing.T, srv *httptest.Server, pool *pgxpool.Pool, idp *fakeIdP, subject string) (*http.Cookie, string) {
	t.Helper()
	idp.subject = subject
	idp.extra = nil
	cookie := signIn(t, srv, idp)
	id := userIDOf(t, srv, cookie)
	if _, err := pool.Exec(context.Background(), `
		insert into org_members (org_id, user_id, role)
		select id, $1, 'admin' from orgs where slug = 'default'`, id); err != nil {
		t.Fatal(err)
	}
	return cookie, id
}

func createOrgReq(t *testing.T, srv *httptest.Server, cookie *http.Cookie, slug, name, claim string) (int, map[string]any) {
	t.Helper()
	body := `{"slug":` + jsonString(slug) + `,"name":` + jsonString(name) + `,"claimValue":` + jsonString(claim) + `}`
	resp, out := doJSON(t, srv, http.MethodPost, "/api/orgs", body, cookie)
	return resp.StatusCode, out
}

func orgCount(t *testing.T, pool *pgxpool.Pool, slug string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), "select count(*) from orgs where slug = $1", slug).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestOperatorCreatesAnOrgThatAClaimJoins(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, opID := operatorSignIn(t, srv, pool, idp, "op-"+s)

	code, out := createOrgReq(t, srv, op, "plat-"+s, "Platform", "platform-"+s)
	if code != http.StatusCreated || out["slug"] != "plat-"+s || out["claimValue"] != "platform-"+s {
		t.Fatalf("create = %d %v, want 201 echoing the org", code, out)
	}
	org, err := (&store.Orgs{Pool: pool}).BySlug(context.Background(), "plat-"+s)
	if err != nil {
		t.Fatal(err)
	}
	if got := memberships(t, pool, opID)[org.ID]; got != store.OrgRoleAdmin {
		t.Fatalf("creator's role in the new org = %q, want admin", got)
	}
	var audits int
	if err := pool.QueryRow(context.Background(), `
		select count(*) from org_audit_log l join orgs o on o.id = l.org_id
		where o.slug = 'default' and l.action = 'org.create' and l.actor_id = $1 and l.detail like $2`,
		opID, "%plat-"+s+"%platform-"+s+"%").Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("org.create audit rows in the default org = %d (%v), want 1", audits, err)
	}

	// Someone whose provider sends the claim joins at sign-in, as a member.
	idp.subject = "joiner-" + s
	idp.extra = map[string]any{"groups": []any{"platform-" + s}}
	joiner := userIDOf(t, srv, signIn(t, srv, idp))
	if got := memberships(t, pool, joiner)[org.ID]; got != store.OrgRoleMember {
		t.Fatalf("claim holder's role = %q, want member", got)
	}
}

// Anyone signed in through OIDC creates an org without a claim value and lands
// in it as its admin, audited in the default org's log.
func TestAnyOIDCUserCreatesAnUnclaimedOrg(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	ctx := context.Background()
	idp.subject, idp.extra = "nobody-"+s, nil
	c := signIn(t, srv, idp)
	id := userIDOf(t, srv, c)

	code, out := createOrgReq(t, srv, c, "mine-"+s, "Mine", "")
	if code != http.StatusCreated || out["slug"] != "mine-"+s {
		t.Fatalf("create = %d %v, want 201", code, out)
	}
	org, err := (&store.Orgs{Pool: pool}).BySlug(ctx, "mine-"+s)
	if err != nil {
		t.Fatal(err)
	}
	if got := memberships(t, pool, id)[org.ID]; got != store.OrgRoleAdmin {
		t.Fatalf("creator's role = %q, want admin", got)
	}
	var unclaimed bool
	var audits int
	if err := pool.QueryRow(ctx, `
		select o.claim_value is null and o.created_by = $1,
		       (select count(*) from org_audit_log l join orgs d on d.id = l.org_id
		        where d.slug = 'default' and l.action = 'org.create' and l.actor_id = $1)
		from orgs o where o.id = $2`, id, org.ID).Scan(&unclaimed, &audits); err != nil || !unclaimed || audits != 1 {
		t.Fatalf("unclaimed+creator = %v, audit rows = %d (%v); want true, 1", unclaimed, audits, err)
	}
}

// A non-operator who sends a claim value is refused, so nobody can capture an
// identity-provider group: neither an unregistered one nor an existing org's.
func TestCreateOrgRefusesAClaimFromANonOperator(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, _ := operatorSignIn(t, srv, pool, idp, "op-"+s)
	if code, _ := createOrgReq(t, srv, op, "held-"+s, "Held", "held-"+s); code != http.StatusCreated {
		t.Fatalf("seed create = %d", code)
	}
	idp.subject, idp.extra = "member-"+s, map[string]any{"groups": []any{"default"}}
	member := signIn(t, srv, idp)
	for _, claim := range []string{"engineering-" + s, "held-" + s} {
		slug := "grab-" + claim
		if code, out := createOrgReq(t, srv, member, slug, "Grab", claim); code != http.StatusForbidden || out["field"] != "claimValue" {
			t.Errorf("claim %q: got %d %v, want 403 naming claimValue", claim, code, out)
		}
		if orgCount(t, pool, slug) != 0 {
			t.Errorf("claim %q: an org was written", claim)
		}
	}
	// Whoever the provider puts in engineering still maps to no org.
	idp.subject, idp.extra = "eng-"+s, map[string]any{"groups": []any{"engineering-" + s}}
	if got := memberships(t, pool, userIDOf(t, srv, signIn(t, srv, idp))); len(got) != 0 {
		t.Fatalf("engineering holder's memberships = %v, want none", got)
	}
}

func TestCreateOrgRefusesARevokedMember(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	revoked, revokedID := operatorSignIn(t, srv, pool, idp, "revoked-"+s)
	if _, err := pool.Exec(context.Background(), "update org_members set revoked_at = now() where user_id = $1", revokedID); err != nil {
		t.Fatal(err)
	}
	// The empty-claim path is the one only the revocation gate refuses.
	if code, out := createOrgReq(t, srv, revoked, "r"+s, "R", ""); code != http.StatusForbidden ||
		out["error"] != "your membership was revoked, so you cannot create an org" {
		t.Errorf("revoked: got %d %v, want 403 naming the revocation", code, out)
	}
	if orgCount(t, pool, "r"+s) != 0 {
		t.Fatal("a revoked member wrote an org")
	}
}

// The default cap is 3 for a non-operator; the operator is exempt.
func TestCreateOrgCapsNonOperators(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, _ := operatorSignIn(t, srv, pool, idp, "op-"+s)
	idp.subject, idp.extra = "user-"+s, nil
	user := signIn(t, srv, idp)
	for i, want := range []int{201, 201, 201, 403} {
		slug := fmt.Sprintf("u%d-%s", i, s)
		if code, out := createOrgReq(t, srv, user, slug, "U", ""); code != want {
			t.Errorf("user create %d: got %d %v, want %d", i+1, code, out, want)
		}
	}
	for i := range 4 {
		slug := fmt.Sprintf("o%d-%s", i, s)
		if code, out := createOrgReq(t, srv, op, slug, "O", slug); code != http.StatusCreated {
			t.Errorf("operator create %d: got %d %v, want 201", i+1, code, out)
		}
	}
}

func TestCreateOrgIsRefusedInOpenMode(t *testing.T) {
	srv := testServer(t)
	pool := testPool(t)
	admin, adminID := signupWithID(t, srv, "Promoted")
	makeOrgAdmin(t, pool, adminID)
	slug := "open" + randomSlugSuffix(t)
	if code, out := createOrgReq(t, srv, admin, slug, "Open", slug); code != http.StatusForbidden ||
		!strings.Contains(out["error"].(string), "AUTH_MODE=oidc") {
		t.Fatalf("open mode, SQL-promoted admin: got %d %v, want the open-mode 403", code, out)
	}
	if orgCount(t, pool, slug) != 0 {
		t.Fatal("open mode wrote an org")
	}
}

func TestCreateOrgConflictsAndInvalidInputNameTheField(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, _ := operatorSignIn(t, srv, pool, idp, "op-"+s)
	if code, _ := createOrgReq(t, srv, op, "a"+s, "A", "a"+s); code != http.StatusCreated {
		t.Fatalf("seed create = %d", code)
	}
	for _, c := range []struct {
		slug, name, claim string
		code              int
		field             string
	}{
		{"a" + s, "A", "fresh-" + s, http.StatusConflict, "slug"},
		{"b" + s, "B", "a" + s, http.StatusConflict, "claimValue"},
		{"Bad" + s, "B", "c" + s, http.StatusBadRequest, "slug"},
		{"b" + s, " ", "c" + s, http.StatusBadRequest, "name"},
		{"b" + s, "B", " padded", http.StatusBadRequest, "claimValue"},
		{"b" + s, "B", strings.Repeat("c", 257), http.StatusBadRequest, "claimValue"},
		{"b" + s, "B", "default", http.StatusBadRequest, "claimValue"},
		{"b" + s, "B", "", http.StatusBadRequest, "claimValue"},
		{"b" + s, "a\x00b", "c" + s, http.StatusBadRequest, "name"},
		{"b" + s, "B", "c\x00" + s, http.StatusBadRequest, "claimValue"},
		{"b" + s, "B", "default\u200b", http.StatusBadRequest, "claimValue"},
	} {
		code, out := createOrgReq(t, srv, op, c.slug, c.name, c.claim)
		if code != c.code || out["field"] != c.field {
			t.Errorf("%q/%q/%q: got %d %v, want %d naming %s", c.slug, c.name, c.claim, code, out, c.code, c.field)
		}
	}
	if orgCount(t, pool, "b"+s) != 0 {
		t.Fatal("a refused create wrote an org")
	}
}

// The default org's configured claim (PARLEY_DEFAULT_ORG_CLAIM) is its
// claim_value, so creating an org with it is a conflict, not a second owner.
func TestCreateOrgRefusesTheDefaultOrgsConfiguredClaim(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, _ := operatorSignIn(t, srv, pool, idp, "op-"+s)
	orgs := &store.Orgs{Pool: pool}
	ctx := context.Background()
	var was string
	if err := pool.QueryRow(ctx, "select claim_value from orgs where slug = 'default'").Scan(&was); err != nil {
		t.Fatal(err)
	}
	if err := orgs.SetClaimValue(ctx, store.DefaultOrgSlug, "corp-"+s); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = orgs.SetClaimValue(ctx, store.DefaultOrgSlug, was) })
	if code, out := createOrgReq(t, srv, op, "c"+s, "C", "corp-"+s); code != http.StatusConflict || out["field"] != "claimValue" {
		t.Fatalf("configured default claim: got %d %v, want 409 claimValue", code, out)
	}
}

func TestCreateOrgAuditFailureLeavesNoOrg(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, _ := operatorSignIn(t, srv, pool, idp, "op-"+s)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		create or replace function test_fail_org_audit() returns trigger language plpgsql as $$
		begin
			if new.action = 'org.create' then raise exception 'injected audit failure'; end if;
			return new;
		end $$;
		create trigger test_fail_org_audit before insert on org_audit_log
		for each row execute function test_fail_org_audit();`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, "drop trigger if exists test_fail_org_audit on org_audit_log; drop function if exists test_fail_org_audit()")
	})
	if code, out := createOrgReq(t, srv, op, "f"+s, "F", "f"+s); code != http.StatusInternalServerError {
		t.Fatalf("audit failure: got %d %v, want 500", code, out)
	}
	if orgCount(t, pool, "f"+s) != 0 {
		t.Fatal("an org survived its failed audit write")
	}
}

func TestCreateOrgInheritsTheAPIRequestGuards(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, _ := operatorSignIn(t, srv, pool, idp, "op-"+s)
	body := `{"slug":"g` + s + `","name":"G","claimValue":"g` + s + `"}`
	for name, set := range map[string]func(*http.Request){
		"cross-site origin": func(r *http.Request) {
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Origin", "https://evil.example")
		},
		"form body": func(r *http.Request) { r.Header.Set("Content-Type", "application/x-www-form-urlencoded") },
	} {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/orgs", strings.NewReader(body))
		set(req)
		req.AddCookie(op)
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden && resp.StatusCode != http.StatusUnsupportedMediaType {
			t.Errorf("%s: got %d, want a refusal", name, resp.StatusCode)
		}
	}
	if orgCount(t, pool, "g"+s) != 0 {
		t.Fatal("a guarded request wrote an org")
	}
}

func TestCreateOrgRejectsUnknownFieldsAndTrailingData(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	op, _ := operatorSignIn(t, srv, pool, idp, "op-"+s)
	valid := `{"slug":"u` + s + `","name":"U","claimValue":"u` + s + `"}`
	for name, body := range map[string]string{
		"unknown field": `{"slug":"u` + s + `","name":"U","claimValue":"u` + s + `","admin":"x"}`,
		"trailing data": valid + `{}`,
	} {
		if resp, out := doJSON(t, srv, http.MethodPost, "/api/orgs", body, op); resp.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: got %d %v, want 400", name, resp.StatusCode, out)
		}
	}
	if orgCount(t, pool, "u"+s) != 0 {
		t.Fatal("a malformed body wrote an org")
	}
}

// The route tables refuse embedded sessions and link guests before this gate
// runs, so the gate's own refusal is tested directly: both carry the user id
// of a real default-org admin, who is an operator on their own.
func TestInstanceOperatorRefusesEmbeddedAndLinkGuestPrincipals(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test"})
	_, id := signupWithID(t, srv, "Operator")
	makeOrgAdmin(t, pool, id)
	a := &app{orgs: &store.Orgs{Pool: pool}}
	ctx := context.Background()
	for name, c := range map[string]struct {
		p    Principal
		want bool
	}{
		"admin":      {Principal{UserID: id}, true},
		"embedded":   {Principal{UserID: id, Embedded: true}, false},
		"link guest": {Principal{UserID: id, LinkSessionID: "00000000-0000-0000-0000-000000000001"}, false},
	} {
		if _, got, err := a.instanceOperator(ctx, c.p); err != nil || got != c.want {
			t.Errorf("%s: instanceOperator = %v, %v; want %v, nil", name, got, err, c.want)
		}
	}
}

// The cap holds even where the database defaults to repeatable read: the
// create pins its own isolation, so the count sees the creates it waited on.
func TestCreateOrgCapHoldsUnderRepeatableReadDefault(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	_ = testPool(t)
	cfg, err := pgxpool.ParseConfig(dbtest.DSN(t))
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["default_transaction_isolation"] = "repeatable read"
	cfg.MaxConns = 16
	app := "cap-" + s
	cfg.ConnConfig.RuntimeParams["application_name"] = app
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	srv := testServerWith(t, pool, Options{
		AllowedOrigin: "http://example.test",
		AuthMode:      ModeOIDC,
		OIDC: auth.New(auth.Config{
			Issuer: idp.URL, ClientID: "parley-test", RedirectURL: "http://example.test/auth/callback",
		}),
	})
	idp.subject, idp.extra = "rr-"+s, nil
	// One session per request: concurrent use of one session row is its own
	// serialization conflict under repeatable read, unrelated to the cap.
	codes := make([]int, 8)
	cookies := make([]*http.Cookie, len(codes))
	for i := range cookies {
		cookies[i] = signIn(t, srv, idp)
	}
	// Hold the creator's row so every create blocks on it. Under repeatable
	// read each one has then taken its snapshot before the first commit,
	// which is the overlap the cap must survive.
	userID := userIDOf(t, srv, cookies[0])
	// Every database call below shares one 20s deadline.
	deadline := time.Now().Add(20 * time.Second)
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	t.Cleanup(cancel)
	srv.Client().Timeout = 30 * time.Second
	var wg sync.WaitGroup
	// Cleanups run last-in first-out: the holder rolls back (a no-op once
	// committed) before the requests are waited on, so an early exit cannot
	// leave them blocked behind it.
	t.Cleanup(wg.Wait)
	holder, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		rctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = holder.Rollback(rctx)
	})
	if _, err := holder.Exec(ctx, "select 1 from users where id = $1 for update", userID); err != nil {
		t.Fatal(err)
	}
	outs := make([]map[string]any, len(codes))
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i], outs[i] = createOrgReq(t, srv, cookies[i], fmt.Sprintf("rr%d-%s", i, s), "R", "")
		}()
	}
	// Only this test's server connections count, so an unrelated waiter
	// elsewhere in the database cannot release the holder early.
	for waiting := 0; waiting < len(codes); {
		if time.Now().After(deadline) {
			t.Fatalf("only %d creates reached the lock", waiting)
		}
		if err := pool.QueryRow(ctx, `
			select count(*) from pg_stat_activity
			where application_name = $1 and wait_event_type = 'Lock'`, app).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
	}
	if err := holder.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	created, capped := 0, 0
	for i, c := range codes {
		switch {
		case c == http.StatusCreated:
			created++
		case c == http.StatusForbidden && outs[i]["error"] == store.ErrOrgCapReached.Error():
			capped++
		}
	}
	if capped != 5 {
		t.Errorf("cap refusals = %d (%v %v), want 5", capped, codes, outs)
	}
	if created != 3 {
		t.Fatalf("parallel creates under repeatable read: %d created (%v), want 3", created, codes)
	}
}
