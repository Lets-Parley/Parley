package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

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

func TestCreateOrgRefusesEveryoneButTheOperator(t *testing.T) {
	idp := newFakeIdP(t)
	s := randomSlugSuffix(t)
	srv, pool := oidcServerMapping(t, idp, "", BootstrapAdmin{})
	ctx := context.Background()
	try := func(who string, c *http.Cookie) {
		t.Helper()
		slug := "x" + strings.ReplaceAll(who, " ", "") + s
		if code, out := createOrgReq(t, srv, c, slug, "X", slug); code != http.StatusForbidden {
			t.Errorf("%s: got %d %v, want 403", who, code, out)
		}
		if orgCount(t, pool, slug) != 0 {
			t.Errorf("%s: an org was written", who)
		}
	}

	// A default-org member.
	idp.subject, idp.extra = "member-"+s, map[string]any{"groups": []any{"default"}}
	try("member", signIn(t, srv, idp))

	// An admin of a non-default org only.
	idp.subject, idp.extra = "other-"+s, nil
	other := signIn(t, srv, idp)
	if _, err := pool.Exec(ctx, "insert into org_members (org_id, user_id, role) values ($1, $2, 'admin')",
		newOrgRow(t, pool), userIDOf(t, srv, other)); err != nil {
		t.Fatal(err)
	}
	try("other admin", other)

	// A revoked default-org admin.
	revoked, revokedID := operatorSignIn(t, srv, pool, idp, "revoked-"+s)
	if _, err := pool.Exec(ctx, "update org_members set revoked_at = now() where user_id = $1", revokedID); err != nil {
		t.Fatal(err)
	}
	try("revoked admin", revoked)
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
