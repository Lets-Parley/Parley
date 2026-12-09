package api

import (
	"context"
	"crypto/rand"
	"net/http"
	"testing"
)

// memberOnlyKeys are the directory fields a row carries only for a space the
// caller belongs to.
var memberOnlyKeys = []string{"role", "liveSessions", "memberCount", "memberPreview", "lastSession"}

func directoryRow(t *testing.T, rows []map[string]any, slug string) map[string]any {
	t.Helper()
	for _, row := range rows {
		if row["slug"] == slug {
			return row
		}
	}
	t.Fatalf("%q is not in the directory: %v", slug, rows)
	return nil
}

func assertNoInside(t *testing.T, row map[string]any, why string) {
	t.Helper()
	for _, k := range memberOnlyKeys {
		if v, ok := row[k]; ok {
			t.Errorf("%s: row carries %q = %v, want it absent", why, k, v)
		}
	}
}

// A member's row says what is going on inside; a link holder seated in the
// space is neither counted nor shown.
func TestOrgDirectoryPreviewsMemberSpaces(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	ctx := context.Background()

	fay := signup(t, srv, "Fay")
	slug := createOpenSpace(t, srv, "Preview "+randomSlugSuffix(t), fay)["slug"].(string)
	ada := signup(t, srv, "Ada")
	if resp := joinSpace(t, srv, slug, ada); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("join = %d", resp.StatusCode)
	}
	if resp, _ := createSession(t, srv, slug, "poker", "Sprint 9", fay); resp.StatusCode != http.StatusCreated {
		t.Fatalf("create session = %d", resp.StatusCode)
	}
	var spaceID string
	if err := pool.QueryRow(ctx, "select id::text from spaces where slug = $1", slug).Scan(&spaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `insert into sessions (space_id, kind, title, facilitator_id, ended_at)
		select $1, 'poker', 'Sprint 8', user_id, now() from members where space_id = $1 limit 1`, spaceID); err != nil {
		t.Fatal(err)
	}
	// A link guest with a members row anyway: the link_id filter must hold on its own.
	token := make([]byte, 32)
	rand.Read(token)
	var linkID, guest string
	if err := pool.QueryRow(ctx, `
		insert into session_links (session_id, created_by, token_hash, expires_at)
		select s.id, m.user_id, $2, now() + interval '1 day'
		from sessions s join members m on m.space_id = s.space_id
		where s.space_id = $1 and s.ended_at is null limit 1 returning id::text`, spaceID, token).Scan(&linkID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, "insert into users (name, link_id) values ('Guest', $1) returning id::text", linkID).Scan(&guest); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "insert into members (space_id, user_id) values ($1, $2)", spaceID, guest); err != nil {
		t.Fatal(err)
	}

	// A space Fay belongs to in another org never shows on this org's list.
	otherSlug := "elsewhere-" + randomSlugSuffix(t)
	var otherOrg string
	if err := pool.QueryRow(ctx, "insert into orgs (slug, name, claim_value) values ($1, 'Other', $1) returning id", otherSlug).Scan(&otherOrg); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), "delete from orgs where id = $1", otherOrg) })
	if _, err := pool.Exec(ctx, `with sp as (insert into spaces (org_id, slug, name, passcode) values ($1, $2, 'Elsewhere', '') returning id)
		insert into members (space_id, user_id, role) select sp.id, $3, 'owner' from sp`, otherOrg, otherSlug, userIDOf(t, srv, fay)); err != nil {
		t.Fatal(err)
	}

	_, rows := listOrgSpaces(t, srv, fay)
	for _, r := range rows {
		if r["slug"] == otherSlug {
			t.Fatalf("a space in another org is on this org's list: %v", r)
		}
	}
	row := directoryRow(t, rows, slug)
	if row["role"] != "owner" {
		t.Errorf("role = %v, want owner", row["role"])
	}
	if row["memberCount"] != float64(2) {
		t.Errorf("memberCount = %v, want 2 (link holder excluded)", row["memberCount"])
	}
	preview, _ := row["memberPreview"].([]any)
	if len(preview) != 2 {
		t.Fatalf("memberPreview = %v, want Ada and Fay", row["memberPreview"])
	}
	if p := preview[0].(map[string]any); p["name"] != "Ada" || p["userId"] == guest {
		t.Errorf("memberPreview[0] = %v, want Ada", p)
	}
	live, _ := row["liveSessions"].([]any)
	if len(live) != 1 {
		t.Fatalf("liveSessions = %v, want the one open room", row["liveSessions"])
	}
	if s := live[0].(map[string]any); s["title"] != "Sprint 9" || s["kindDisplay"] == "" || s["kind"] != "poker" {
		t.Errorf("liveSessions[0] = %v", s)
	}
	if last, _ := row["lastSession"].(map[string]any); last["title"] != "Sprint 8" {
		t.Errorf("lastSession = %v, want Sprint 8", row["lastSession"])
	}

	// A member removed from the space is back to a stranger's row.
	if _, err := pool.Exec(ctx, "delete from members where space_id = $1 and user_id = $2", spaceID, userIDOf(t, srv, ada)); err != nil {
		t.Fatal(err)
	}
	_, rows = listOrgSpaces(t, srv, ada)
	for _, r := range rows {
		if r["slug"] == slug {
			t.Fatalf("a private space lists to a removed member: %v", r)
		}
	}
	makeOrgVisible(t, pool, slug)
	_, rows = listOrgSpaces(t, srv, ada)
	assertNoInside(t, directoryRow(t, rows, slug), "removed member")
}

// Listing is not entry: a listed passcode space the caller has not joined
// names no room, no title and no person.
func TestOrgDirectoryHidesInsideFromNonMembers(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})

	fay := signup(t, srv, "Fay")
	_, sp := createSpace(t, srv, "Locked "+randomSlugSuffix(t), fay)
	slug := sp["slug"].(string)
	makeOrgVisible(t, pool, slug)
	if resp, _ := createSession(t, srv, slug, "poker", "Secret", fay); resp.StatusCode != http.StatusCreated {
		t.Fatalf("create session = %d", resp.StatusCode)
	}

	ada := signup(t, srv, "Ada")
	_, rows := listOrgSpaces(t, srv, ada)
	row := directoryRow(t, rows, slug)
	if row["protected"] != true {
		t.Fatalf("expected a passcode space, got %v", row)
	}
	assertNoInside(t, row, "non-member of a listed passcode space")
}
