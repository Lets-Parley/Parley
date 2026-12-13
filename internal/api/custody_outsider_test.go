package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// otherOrgAdmin makes a second org and an admin of it who belongs nowhere
// else, and returns that org's admin path, the admin and the org's slug.
func otherOrgAdmin(t *testing.T, pool *pgxpool.Pool, adminID string, claimed bool) (string, string) {
	t.Helper()
	ctx := context.Background()
	orgID := newOrgRow(t, pool)
	var slug string
	if err := pool.QueryRow(ctx, "select slug from orgs where id = $1", orgID).Scan(&slug); err != nil {
		t.Fatal(err)
	}
	if !claimed {
		if _, err := pool.Exec(ctx, "update orgs set claim_value = null where id = $1", orgID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, "delete from org_members where user_id = $1", adminID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "insert into org_members (org_id, user_id, role) values ($1, $2, 'admin')", orgID, adminID); err != nil {
		t.Fatal(err)
	}
	return "/api/orgs/" + slug + "/admin", slug
}

func orgSlugsOf(t *testing.T, srv *httptest.Server, cookie *http.Cookie) map[string]bool {
	t.Helper()
	resp, err := srv.Client().Do(func() *http.Request {
		r, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/orgs", nil)
		r.AddCookie(cookie)
		return r
	}())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var orgs []struct{ Slug string }
	if err := json.NewDecoder(resp.Body).Decode(&orgs); err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, o := range orgs {
		got[o.Slug] = true
	}
	return got
}

func orgMemberRows(t *testing.T, pool *pgxpool.Pool, slug, userID string) (rows, revoked int) {
	t.Helper()
	if err := pool.QueryRow(context.Background(), `
		select count(*), count(m.revoked_at) from org_members m join orgs o on o.id = m.org_id
		where o.slug = $1 and m.user_id = $2`, slug, userID).Scan(&rows, &revoked); err != nil {
		t.Fatal(err)
	}
	return rows, revoked
}

// In a self-service org nobody can join by claim, so its admin revoking an
// outsider is refused as if the account did not exist, and reaches nothing.
func TestSelfServiceOrgRefusesRevokingAnOutsider(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	bAdmin, bAdminID := signupWithID(t, srv, "B Admin")
	bPath, bSlug := otherOrgAdmin(t, pool, bAdminID, false)
	ada, adaID := signupWithID(t, srv, "Ada")
	token := mintICS(t, srv, ada, 0)

	audits := func() (n int) {
		t.Helper()
		if err := pool.QueryRow(context.Background(), `
			select count(*) from org_audit_log l join orgs o on o.id = l.org_id where o.slug = $1`, bSlug).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := audits()
	resp, body := doJSON(t, srv, http.MethodDelete, bPath+"/members/"+adaID, "", bAdmin)
	if resp.StatusCode != http.StatusNotFound || body["error"] != "no such member" {
		t.Fatalf("revoke outsider = %d %v, want 404 no such member", resp.StatusCode, body)
	}
	// An unknown account gets the very same answer.
	resp, unknown := doJSON(t, srv, http.MethodDelete, bPath+"/members/00000000-0000-0000-0000-00000000beef", "", bAdmin)
	if resp.StatusCode != http.StatusNotFound || unknown["error"] != "no such member" {
		t.Fatalf("revoke unknown = %d %v, want the same 404", resp.StatusCode, unknown)
	}
	if after := audits(); after != before {
		t.Fatalf("audit rows went %d to %d, want no audit for a refused revoke", before, after)
	}
	if r, _ := getICS(t, srv, token); r.StatusCode != http.StatusOK {
		t.Fatalf("outsider's calendar feed = %d, want 200", r.StatusCode)
	}
	resp, body = doJSON(t, srv, http.MethodPost, bPath+"/members/"+adaID+"/restore", "", bAdmin)
	if resp.StatusCode != http.StatusNotFound || orgSlugsOf(t, srv, ada)[bSlug] {
		t.Fatalf("restore outsider = %d %v, enrolled %v; want 404 and not enrolled", resp.StatusCode, body, orgSlugsOf(t, srv, ada)[bSlug])
	}
	if n, _ := orgMemberRows(t, pool, bSlug, adaID); n != 0 {
		t.Fatalf("org_members rows for the outsider = %d, want 0", n)
	}
	code, raw := getRaw(t, srv, bPath+"/members", bAdmin)
	if code != http.StatusOK || strings.Contains(string(raw), adaID) {
		t.Fatalf("member list = %d, mentions the outsider: %v", code, strings.Contains(string(raw), adaID))
	}
}

// A claimed org keeps main's behavior: the preemptive tombstone is written.
func TestClaimedOrgStillTombstonesAnOutsider(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	bAdmin, bAdminID := signupWithID(t, srv, "B Admin")
	bPath, bSlug := otherOrgAdmin(t, pool, bAdminID, true)
	_, adaID := signupWithID(t, srv, "Ada")

	if got, err := requestStatus(srv, "DELETE", bPath+"/members/"+adaID, "", bAdmin); err != nil || got != http.StatusNoContent {
		t.Fatalf("revoke outsider = %d (%v), want 204", got, err)
	}
	if n, revoked := orgMemberRows(t, pool, bSlug, adaID); n != 1 || revoked != 1 {
		t.Fatalf("tombstone rows = %d revoked %d, want 1 and 1", n, revoked)
	}
}

// A real former member of a self-service org is revoked and restored as before.
func TestSelfServiceOrgRestoresAFormerMember(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	bAdmin, bAdminID := signupWithID(t, srv, "B Admin")
	bPath, bSlug := otherOrgAdmin(t, pool, bAdminID, false)
	ada, adaID := signupWithID(t, srv, "Ada")
	if _, err := pool.Exec(context.Background(), `
		insert into org_members (org_id, user_id, role) select id, $1, 'member' from orgs where slug = $2`, adaID, bSlug); err != nil {
		t.Fatal(err)
	}
	if got, err := requestStatus(srv, "DELETE", bPath+"/members/"+adaID, "", bAdmin); err != nil || got != http.StatusNoContent {
		t.Fatalf("revoke = %d (%v), want 204", got, err)
	}
	if orgSlugsOf(t, srv, ada)[bSlug] {
		t.Fatal("a revoked member still lists the org")
	}
	if got, err := requestStatus(srv, "POST", bPath+"/members/"+adaID+"/restore", "", bAdmin); err != nil || got != http.StatusNoContent {
		t.Fatalf("restore = %d (%v), want 204", got, err)
	}
	if !orgSlugsOf(t, srv, ada)[bSlug] {
		t.Fatal("restoring a former member did not re-enroll them")
	}
}

// A replica still on the older revoke writes the outsider tombstone and the
// calendar revoke in one transaction; the database refuses the tombstone, so
// both roll back. An upsert over a real member still goes through.
func TestOlderRevokeSQLCannotTombstoneAnOutsiderInASelfServiceOrg(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	_, bAdminID := signupWithID(t, srv, "B Admin")
	_, bSlug := otherOrgAdmin(t, pool, bAdminID, false)
	ada, adaID := signupWithID(t, srv, "Ada")
	token := mintICS(t, srv, ada, 0)
	ctx := context.Background()
	var orgID string
	if err := pool.QueryRow(ctx, "select id from orgs where slug = $1", bSlug).Scan(&orgID); err != nil {
		t.Fatal(err)
	}
	oldRevoke := func(userID string) error {
		return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `
				insert into org_members (org_id, user_id, role, revoked_at)
				values ($1, $2, $3, now())
				on conflict (org_id, user_id) do update set revoked_at = now()`,
				orgID, userID, "member"); err != nil {
				return err
			}
			_, err := tx.Exec(ctx,
				"update ics_feed_tokens set revoked_at = now() where user_id = $1 and revoked_at is null", userID)
			return err
		})
	}
	if err := oldRevoke(adaID); err == nil {
		t.Fatal("the older revoke wrote an outsider tombstone in a self-service org")
	}
	if n, _ := orgMemberRows(t, pool, bSlug, adaID); n != 0 {
		t.Fatalf("org_members rows for the outsider = %d, want 0", n)
	}
	if r, _ := getICS(t, srv, token); r.StatusCode != http.StatusOK {
		t.Fatalf("outsider's calendar feed = %d after the refused revoke, want 200", r.StatusCode)
	}
	if err := oldRevoke(bAdminID); err != nil {
		t.Fatalf("the older revoke of a real member: %v, want it to go through", err)
	}
	if n, revoked := orgMemberRows(t, pool, bSlug, bAdminID); n != 1 || revoked != 1 {
		t.Fatalf("real member rows = %d revoked %d, want 1 and 1", n, revoked)
	}
}
