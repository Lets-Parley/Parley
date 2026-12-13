package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// otherOrgAdmin makes a second org and an admin of it who belongs nowhere
// else, and returns that org's admin path, the admin and the org's slug.
func otherOrgAdmin(t *testing.T, pool *pgxpool.Pool, adminID string) (string, string) {
	t.Helper()
	ctx := context.Background()
	orgID := newOrgRow(t, pool)
	var slug string
	if err := pool.QueryRow(ctx, "select slug from orgs where id = $1", orgID).Scan(&slug); err != nil {
		t.Fatal(err)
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

// An admin of org B revoking someone who was never in B writes the tombstone
// but must not reach that person's credentials from org A.
func TestRevokingAnOutsiderLeavesTheirCalendarFeed(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	bAdmin, bAdminID := signupWithID(t, srv, "B Admin")
	bPath, _ := otherOrgAdmin(t, pool, bAdminID)
	ada, adaID := signupWithID(t, srv, "Ada")
	token := mintICS(t, srv, ada, 0)

	if got, err := requestStatus(srv, "DELETE", bPath+"/members/"+adaID, "", bAdmin); err != nil || got != http.StatusNoContent {
		t.Fatalf("revoke outsider = %d (%v), want 204", got, err)
	}
	if resp, _ := getICS(t, srv, token); resp.StatusCode != http.StatusOK {
		t.Fatalf("outsider's org-A calendar feed = %d after org B revoked them, want 200", resp.StatusCode)
	}
}

// Restoring a tombstone written for someone who never joined removes it; it
// does not enroll them.
func TestRestoringAPreemptiveTombstoneDoesNotEnroll(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	bAdmin, bAdminID := signupWithID(t, srv, "B Admin")
	bPath, bSlug := otherOrgAdmin(t, pool, bAdminID)
	ada, adaID := signupWithID(t, srv, "Ada")

	if got, err := requestStatus(srv, "DELETE", bPath+"/members/"+adaID, "", bAdmin); err != nil || got != http.StatusNoContent {
		t.Fatalf("revoke outsider = %d (%v), want 204", got, err)
	}
	if got, err := requestStatus(srv, "POST", bPath+"/members/"+adaID+"/restore", "", bAdmin); err != nil || got != http.StatusNoContent {
		t.Fatalf("restore = %d (%v), want 204", got, err)
	}
	if orgSlugsOf(t, srv, ada)[bSlug] {
		t.Fatal("restoring a preemptive tombstone enrolled someone who never joined")
	}
}

// A real former member is restored as before.
func TestRestoringAFormerMemberReenrolls(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	bAdmin, bAdminID := signupWithID(t, srv, "B Admin")
	bPath, bSlug := otherOrgAdmin(t, pool, bAdminID)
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
