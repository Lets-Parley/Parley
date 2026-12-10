package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/store"
)

// custodyPath is the custody tree's prefix for the default org.
const custodyPath = "/api/orgs/" + store.DefaultOrgSlug + "/admin"

// makeOrgAdmin promotes an account to admin of the default org. Signing up
// enrols the caller as an ordinary member, and nothing in the API promotes
// anyone yet — the bootstrap-admin path is configuration, not a route — so the
// row is written directly.
func makeOrgAdmin(t *testing.T, pool *pgxpool.Pool, userID string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(),
		"update org_members set role = 'admin', revoked_at = null where user_id = $1", userID); err != nil {
		t.Fatal(err)
	}
}

// custodyServer is a server plus an org admin who is deliberately a member of
// no space in it: every custody test starts from the outsider the phase exists
// to constrain.
func custodyServer(t *testing.T) (*httptest.Server, *pgxpool.Pool, *http.Cookie, string) {
	t.Helper()
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	admin, adminID := signupWithID(t, srv, "Admin")
	makeOrgAdmin(t, pool, adminID)
	return srv, pool, admin, adminID
}

// custodyList reads the custody tree and hands back the raw JSON objects, so a
// test can assert on the keys a handler actually wrote rather than on the
// struct it was supposed to write.
func custodyList(t *testing.T, srv *httptest.Server, cookie *http.Cookie) (*http.Response, []map[string]json.RawMessage) {
	t.Helper()
	req, _ := http.NewRequest("GET", srv.URL+custodyPath+"/spaces", nil)
	if cookie != nil {
		req.AddCookie(cookie)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var spaces []map[string]json.RawMessage
	json.NewDecoder(resp.Body).Decode(&spaces)
	return resp, spaces
}

func custodyDo(t *testing.T, srv *httptest.Server, method, path, body string, cookie *http.Cookie) (*http.Response, map[string]any) {
	t.Helper()
	return doJSON(t, srv, method, custodyPath+path, body, cookie)
}

// privateSpace creates a space owned by somebody other than the admin: the
// outsider's-eye view every custody test starts from. The passcode comes back
// too, so a test that needs a second real member can put one there without
// reaching into the database.
func privateSpace(t *testing.T, srv *httptest.Server) (slug string, owner *http.Cookie, ownerID, passcode string) {
	t.Helper()
	owner, ownerID = signupWithID(t, srv, "Owner")
	resp, created := createSpace(t, srv, "Private "+randomSlugSuffix(t), owner)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d: %v", resp.StatusCode, created)
	}
	passcode, _ = created["passcode"].(string)
	return created["slug"].(string), owner, ownerID, passcode
}

// joinSpace puts an ordinary org member inside a space through the front door.
func custodyJoin(t *testing.T, srv *httptest.Server, slug, passcode string, cookie *http.Cookie) {
	t.Helper()
	got, err := requestStatus(srv, "POST",
		"/api/orgs/"+store.DefaultOrgSlug+"/spaces/"+slug+"/join", `{"passcode":"`+passcode+`"}`, cookie)
	if err != nil || got != http.StatusNoContent {
		t.Fatalf("join = %d (%v), want 204", got, err)
	}
}

// TestCustodySpaceCarriesOnlyTheAllowList unmarshals into raw JSON rather than
// into CustodySpace: decoding into the struct would silently drop any extra
// key a handler marshaling an untyped map had added, which is the exact
// mistake this is here to catch.
func TestCustodySpaceCarriesOnlyTheAllowList(t *testing.T) {
	srv, _, admin, _ := custodyServer(t)
	privateSpace(t, srv)

	resp, spaces := custodyList(t, srv, admin)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("custody list = %d, want 200", resp.StatusCode)
	}
	if len(spaces) == 0 {
		t.Fatal("the custody list is empty: an org admin must see every space in the org, private ones included")
	}
	allowed := map[string]bool{
		"id": true, "slug": true, "name": true, "ownerIds": true,
		"visibility": true, "memberCount": true, "archivedAt": true, "protected": true,
	}
	for _, sp := range spaces {
		for key := range sp {
			if !allowed[key] {
				t.Errorf("the custody view carries %q, which is not on the allow-list — custody is metadata, never anything said in the space", key)
			}
		}
	}
}

// TestCustodySpaceReportsEveryOwner: ownership is a set, and a view that named
// one owner would misreport every co-owned space.
func TestCustodySpaceReportsEveryOwner(t *testing.T) {
	srv, _, admin, _ := custodyServer(t)
	slug, owner, ownerID, passcode := privateSpace(t, srv)

	ids := []string{ownerID}
	for _, name := range []string{"Second", "Third"} {
		cookie, id := signupWithID(t, srv, name)
		custodyJoin(t, srv, slug, passcode, cookie)
		if resp, body := setRole(t, srv, slug, id, store.RoleOwner, owner); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("promote = %d %s", resp.StatusCode, body)
		}
		ids = append(ids, id)
	}

	_, spaces := custodyList(t, srv, admin)
	for _, sp := range spaces {
		if string(sp["slug"]) != `"`+slug+`"` {
			continue
		}
		var owners []string
		json.Unmarshal(sp["ownerIds"], &owners)
		if len(owners) != 3 {
			t.Fatalf("ownerIds = %v, want all three of %v", owners, ids)
		}
		for _, want := range ids {
			if !strings.Contains(strings.Join(owners, ","), want) {
				t.Errorf("ownerIds %v is missing owner %s", owners, want)
			}
		}
		return
	}
	t.Fatalf("the custody list does not contain %s", slug)
}

// TestCustodyCannotWidenVisibilityThenJoin walks the whole escalation and
// asserts it stops at the first step. Widening is what makes every later step
// possible: an org-visible space with no passcode is joinable by any org
// member, and joining is roster, presence, votes and standup entries.
func TestCustodyCannotWidenVisibilityThenJoin(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, adminID := custodyServer(t)
	slug, _, _, _ := privateSpace(t, srv)

	resp, body := custodyDo(t, srv, "PATCH", "/spaces/"+slug, `{"visibility":"org"}`, admin)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("custody widening private -> org = %d, want 403: only a space owner may widen (%v)", resp.StatusCode, body)
	}

	var visibility string
	if err := pool.QueryRow(ctx, "select visibility from spaces where slug = $1", slug).Scan(&visibility); err != nil {
		t.Fatal(err)
	}
	if visibility != store.VisibilityPrivate {
		t.Fatalf("visibility = %q after a refused widening, want private", visibility)
	}

	// The second step, attempted anyway: the space must still be invisible in
	// the directory the admin would have to find it through.
	req, _ := http.NewRequest("GET", srv.URL+"/api/orgs/"+store.DefaultOrgSlug+"/spaces", nil)
	req.AddCookie(admin)
	listing, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(listing.Body)
	listing.Body.Close()
	if strings.Contains(string(raw), slug) {
		t.Fatalf("the org directory lists %s to an admin who is not a member of it: %s", slug, raw)
	}

	// The second step, attempted anyway rather than assumed unreachable: the
	// admin does not hold the passcode either, so the walk fails twice over.
	if got, err := requestStatus(srv, "POST",
		"/api/orgs/"+store.DefaultOrgSlug+"/spaces/"+slug+"/join", "{}", admin); err != nil || got != http.StatusForbidden {
		t.Fatalf("the admin joining after a refused widening = %d (%v), want 403", got, err)
	}

	// And membership itself never happened, whatever else the admin tried.
	var member bool
	if err := pool.QueryRow(ctx,
		"select exists (select 1 from members m join spaces sp on sp.id = m.space_id where sp.slug = $1 and m.user_id = $2)",
		slug, adminID).Scan(&member); err != nil {
		t.Fatal(err)
	}
	if member {
		t.Fatal("the org admin ended up a member of a private space they were never in")
	}
}

// TestCustodyOwnershipIsGrantedToMembersOnly. Naming themself, or anyone not
// already in the space, is the privilege-escalation path the purity of the
// custody handlers does not close: the follow-up request goes through the
// ordinary member routes.
func TestCustodyOwnershipIsGrantedToMembersOnly(t *testing.T) {
	srv, _, admin, adminID := custodyServer(t)
	slug, _, _, _ := privateSpace(t, srv)
	_, strangerID := signupWithID(t, srv, "Stranger")

	for name, target := range map[string]string{
		"themself":               adminID,
		"someone else not in it": strangerID,
	} {
		resp, body := custodyDo(t, srv, "POST", "/spaces/"+slug+"/owners", `{"userId":"`+target+`"}`, admin)
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("granting ownership to %s = %d, want 403 (%v)", name, resp.StatusCode, body)
		}
	}
}

// TestAnOrgAdminInsideASpaceStillCannotPromoteThemself. An admin who is also
// an ordinary member of the space — somebody promoted to org admin after
// having joined a room — is the only shape that reaches the self-grant refusal
// at all: for an admin who is not a member, the members-only rule refuses the
// same request first, and the check would be dead code.
func TestAnOrgAdminInsideASpaceStillCannotPromoteThemself(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, adminID := custodyServer(t)
	slug, _, _, passcode := privateSpace(t, srv)
	custodyJoin(t, srv, slug, passcode, admin)

	resp, body := custodyDo(t, srv, "POST", "/spaces/"+slug+"/owners", `{"userId":"`+adminID+`"}`, admin)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("an org admin who is a member granting themself ownership = %d, want 403 (%v)", resp.StatusCode, body)
	}
	var role string
	if err := pool.QueryRow(ctx,
		"select m.role from members m join spaces sp on sp.id = m.space_id where sp.slug = $1 and m.user_id = $2",
		slug, adminID).Scan(&role); err != nil {
		t.Fatal(err)
	}
	if role != store.RoleMember {
		t.Fatalf("the admin's role in the space is %q — custody is management, not membership, and an admin never promotes themself", role)
	}
}

// TestCustodyOwnershipGrantIsAdditive: custody repairs "our only owner left",
// it never decides who runs a room the admin is not in.
func TestCustodyOwnershipGrantIsAdditive(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, _ := custodyServer(t)
	slug, _, ownerID, passcode := privateSpace(t, srv)

	second, secondID := signupWithID(t, srv, "Second")
	custodyJoin(t, srv, slug, passcode, second)

	resp, body := custodyDo(t, srv, "POST", "/spaces/"+slug+"/owners", `{"userId":"`+secondID+`"}`, admin)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("granting ownership to a member = %d, want 204 (%v)", resp.StatusCode, body)
	}

	roles := map[string]string{}
	rows, err := pool.Query(ctx,
		"select m.user_id, m.role from members m join spaces sp on sp.id = m.space_id where sp.slug = $1", slug)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id, role string
		if err := rows.Scan(&id, &role); err != nil {
			t.Fatal(err)
		}
		roles[id] = role
	}
	rows.Close()
	if roles[ownerID] != store.RoleOwner {
		t.Errorf("the incumbent owner's role is %q after a custody grant, want owner — custody never demotes", roles[ownerID])
	}
	if roles[secondID] != store.RoleOwner {
		t.Errorf("the promoted member's role is %q, want owner", roles[secondID])
	}
}

// TestClaimingIsRefusedWhileAnyMemberRemains, and audited when it succeeds.
// This is the one path by which an org admin becomes a member of a space they
// were not in, so the record of it is the control that makes it acceptable.
func TestClaimingIsRefusedWhileAnyMemberRemains(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, adminID := custodyServer(t)
	slug, _, _, _ := privateSpace(t, srv)

	resp, body := custodyDo(t, srv, "POST", "/spaces/"+slug+"/claim", "", admin)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("claiming a space that still has members = %d, want 409 (%v)", resp.StatusCode, body)
	}

	if _, err := pool.Exec(ctx,
		"delete from members m using spaces sp where sp.id = m.space_id and sp.slug = $1", slug); err != nil {
		t.Fatal(err)
	}
	resp, body = custodyDo(t, srv, "POST", "/spaces/"+slug+"/claim", "", admin)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("claiming an abandoned space = %d, want 204 (%v)", resp.StatusCode, body)
	}

	var records int
	if err := pool.QueryRow(ctx,
		"select count(*) from org_audit_log where action = 'space.claim' and space_slug = $1 and actor_id = $2",
		slug, adminID).Scan(&records); err != nil {
		t.Fatal(err)
	}
	if records != 1 {
		t.Fatalf("%d audit records for the claim, want 1", records)
	}
}

// TestAnOrgAdminIsAStrangerInsideTheSpace. Asserting only that they are absent
// from the roster would be vacuous — the roster selects from members — so this
// asks the routes an admin would actually try.
func TestAnOrgAdminIsAStrangerInsideTheSpace(t *testing.T) {
	srv, _, admin, _ := custodyServer(t)
	slug, owner, ownerID, _ := privateSpace(t, srv)
	_, sess := createSession(t, srv, slug, "poker", "Private round", owner)
	sessionID := sess["id"].(string)

	for _, tc := range []struct{ method, path, body string }{
		{"GET", "/api/sessions/" + sessionID, ""},
		{"GET", "/api/sessions/" + sessionID + "/export.csv", ""},
		{"POST", "/api/orgs/" + store.DefaultOrgSlug + "/spaces/" + slug + "/members/" + ownerID + "/role", `{"role":"member"}`},
		{"DELETE", "/api/orgs/" + store.DefaultOrgSlug + "/spaces/" + slug + "/members/" + ownerID, ""},
	} {
		got, err := requestStatus(srv, tc.method, tc.path, tc.body, admin)
		if err != nil {
			t.Fatal(err)
		}
		if got != http.StatusNotFound {
			t.Errorf("%s %s as an org admin who is not a space member = %d, want 404", tc.method, tc.path, got)
		}
	}

	ws, resp, err := dialWS(t, srv, sessionID, admin, "")
	if err == nil {
		ws.Close()
		t.Fatal("an org admin who is not a space member opened the room's WebSocket")
	}
	if resp != nil && resp.StatusCode == http.StatusSwitchingProtocols {
		t.Fatalf("the socket upgrade succeeded for a non-member: %d", resp.StatusCode)
	}
}

// TestRevokingASoleOwnerPromotesOrRefuses. A cross-space bulk delete bypasses
// mutateMembership entirely, and 0015 says outright that an ownerless space
// can never be managed by anyone again.
func TestRevokingASoleOwnerPromotesOrRefuses(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, _ := custodyServer(t)
	slug, _, ownerID, passcode := privateSpace(t, srv)

	// No other member: there is nobody to promote, so the revoke must refuse
	// and name the space rather than strand it.
	resp, body := doJSON(t, srv, "DELETE", custodyPath+"/members/"+ownerID, "", admin)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("revoking the sole owner of a space = %d, want 409 (%v)", resp.StatusCode, body)
	}
	if !strings.Contains(strings.ToLower(string(mustJSON(t, body))), slug) {
		t.Errorf("the refusal does not name the blocking space %s: %v", slug, body)
	}
	var stillRevoked bool
	if err := pool.QueryRow(ctx,
		"select exists (select 1 from org_members where user_id = $1 and revoked_at is not null)", ownerID).Scan(&stillRevoked); err != nil {
		t.Fatal(err)
	}
	if stillRevoked {
		t.Fatal("a refused revoke still wrote the tombstone")
	}

	// With somebody left behind, the same revoke promotes them instead.
	second, secondID := signupWithID(t, srv, "Second")
	custodyJoin(t, srv, slug, passcode, second)
	resp, body = doJSON(t, srv, "DELETE", custodyPath+"/members/"+ownerID, "", admin)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("revoking an owner with somebody to promote = %d, want 204 (%v)", resp.StatusCode, body)
	}
	var role string
	if err := pool.QueryRow(ctx,
		"select m.role from members m join spaces sp on sp.id = m.space_id where sp.slug = $1 and m.user_id = $2",
		slug, secondID).Scan(&role); err != nil {
		t.Fatal(err)
	}
	if role != store.RoleOwner {
		t.Fatalf("the remaining member's role is %q, want owner — the space must never be left ownerless", role)
	}
	var owners int
	if err := pool.QueryRow(ctx,
		"select count(*) from members m join spaces sp on sp.id = m.space_id where sp.slug = $1 and m.role = 'owner'", slug).Scan(&owners); err != nil {
		t.Fatal(err)
	}
	if owners == 0 {
		t.Fatal("the space is ownerless after a revoke")
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// TestRevokeBlocksAFirstSignInAndUnRevokeRestoresIt. Revocation upserts the
// tombstone: an admin may revoke someone who has no org_members row yet, where
// an update would affect zero rows and the next sign-in would insert a clean
// one.
func TestRevokeBlocksAFirstSignInAndUnRevokeRestoresIt(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, _ := custodyServer(t)

	orgs := &store.Orgs{Pool: pool}
	org, err := orgs.Default(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, hash := store.NewToken()
	newcomer, err := (&store.Users{Pool: pool}).Create(ctx, "Newcomer", hash)
	if err != nil {
		t.Fatal(err)
	}
	// Nobody has enrolled them: there is no org_members row to update.
	if _, err := pool.Exec(ctx, "delete from org_members where user_id = $1", newcomer.ID); err != nil {
		t.Fatal(err)
	}

	if got, err := requestStatus(srv, "DELETE", custodyPath+"/members/"+newcomer.ID, "", admin); err != nil || got != http.StatusNoContent {
		t.Fatalf("revoking somebody with no membership row = %d (%v), want 204", got, err)
	}
	// What a first sign-in does.
	if err := orgs.GrantMember(ctx, org.ID, newcomer.ID, store.OrgRoleMember); err != nil {
		t.Fatal(err)
	}
	member, err := orgs.IsMember(ctx, org.ID, newcomer.ID)
	if err != nil {
		t.Fatal(err)
	}
	if member {
		t.Fatal("a first sign-in walked past the revocation tombstone")
	}

	if got, err := requestStatus(srv, "POST", custodyPath+"/members/"+newcomer.ID+"/restore", "", admin); err != nil || got != http.StatusNoContent {
		t.Fatalf("un-revoking = %d (%v), want 204", got, err)
	}
	if err := orgs.GrantMember(ctx, org.ID, newcomer.ID, store.OrgRoleMember); err != nil {
		t.Fatal(err)
	}
	member, err = orgs.IsMember(ctx, org.ID, newcomer.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !member {
		t.Fatal("un-revoking did not restore membership on the next sign-in")
	}
}

// TestTheLastOrgAdminCannotBeRemovedOrDemoted, matching the ErrLastOwner
// precedent: an org nobody can administer can never be recovered.
func TestTheLastOrgAdminCannotBeRemovedOrDemoted(t *testing.T) {
	srv, _, admin, adminID := custodyServer(t)

	resp, body := custodyDo(t, srv, "POST", "/members/"+adminID+"/role", `{"role":"member"}`, admin)
	if resp.StatusCode != http.StatusConflict {
		t.Errorf("demoting the last org admin = %d, want 409 (%v)", resp.StatusCode, body)
	}
	resp, body = doJSON(t, srv, "DELETE", custodyPath+"/members/"+adminID, "", admin)
	if resp.StatusCode != http.StatusConflict {
		t.Errorf("revoking the last org admin = %d, want 409 (%v)", resp.StatusCode, body)
	}
}

// TestASpaceCannotBeDrivenToZeroMembersAndThenClaimed. Removing members one at
// a time is refused at the last one, and no custody action removes them at all.
func TestASpaceCannotBeDrivenToZeroMembersAndThenClaimed(t *testing.T) {
	srv, _, admin, _ := custodyServer(t)
	slug, owner, ownerID, _ := privateSpace(t, srv)

	resp, body := removeMember(t, srv, slug, ownerID, owner)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("removing the last member (who is the last owner) = %d, want 409 (%s)", resp.StatusCode, body)
	}
	resp2, body2 := custodyDo(t, srv, "POST", "/spaces/"+slug+"/claim", "", admin)
	if resp2.StatusCode != http.StatusConflict {
		t.Fatalf("claiming a space that still has its owner = %d, want 409 (%v)", resp2.StatusCode, body2)
	}
}

// TestPurgeRequiresTheSlugAndReportsWhatItDestroys, and finishes the job: an
// org row left standing behind a restrict foreign key with every space gone is
// a failure, not a success.
func TestPurgeRequiresTheSlugAndReportsWhatItDestroys(t *testing.T) {
	ctx := context.Background()
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})

	// A second org, because purging the default one would leave the instance
	// with no org to fall back to.
	slug := "purgeable-" + randomSlugSuffix(t)
	var orgID string
	if err := pool.QueryRow(ctx,
		"insert into orgs (slug, name, claim_value) values ($1, 'Purgeable', $1) returning id", slug).Scan(&orgID); err != nil {
		t.Fatal(err)
	}
	admin, adminID := signupWithID(t, srv, "Admin")
	if _, err := pool.Exec(ctx,
		"insert into org_members (org_id, user_id, role) values ($1, $2, 'admin')", orgID, adminID); err != nil {
		t.Fatal(err)
	}
	spaceSlug := "doomed-" + randomSlugSuffix(t)
	var spaceID string
	if err := pool.QueryRow(ctx,
		"insert into spaces (org_id, slug, name, creator_id) values ($1, $2, 'Doomed', $3) returning id",
		orgID, spaceSlug, adminID).Scan(&spaceID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx,
		"insert into sessions (space_id, kind, title, facilitator_id, config) values ($1, 'poker', 'Round', $2, '{}')",
		spaceID, adminID); err != nil {
		t.Fatal(err)
	}

	// The database refuses the naive delete: spaces.org_id is on delete restrict.
	if _, err := pool.Exec(ctx, "delete from orgs where id = $1", orgID); err == nil {
		t.Fatal("deleting an org that still owns spaces succeeded — the restrict foreign key is gone")
	}

	base := "/api/orgs/" + slug
	resp, body := doJSON(t, srv, "DELETE", base, `{"confirm":"not-the-slug"}`, admin)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("purge without the org slug = %d, want 400 (%v)", resp.StatusCode, body)
	}
	if body["spaces"] != float64(1) || body["sessions"] != float64(1) {
		t.Errorf("the refusal must state what it would destroy: got %v", body)
	}

	resp, body = doJSON(t, srv, "DELETE", base, `{"confirm":"`+slug+`"}`, admin)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("purge = %d, want 200 (%v)", resp.StatusCode, body)
	}
	if body["spaces"] != float64(1) || body["sessions"] != float64(1) {
		t.Errorf("purge reported %v, want one space and one session", body)
	}

	var orgs, spaces int
	if err := pool.QueryRow(ctx, "select count(*) from orgs where id = $1", orgID).Scan(&orgs); err != nil {
		t.Fatal(err)
	}
	if orgs != 0 {
		t.Fatal("the orgs row survived the purge")
	}
	if err := pool.QueryRow(ctx, "select count(*) from spaces where org_id = $1", orgID).Scan(&spaces); err != nil {
		t.Fatal(err)
	}
	if spaces != 0 {
		t.Fatal("spaces survived the purge")
	}

	// The audit record outlives everything it names, and still says what was
	// purged: that is what the non-cascading foreign keys buy.
	var auditOrg, auditAction string
	if err := pool.QueryRow(ctx,
		"select org_slug, action from org_audit_log where action = 'org.purge' and org_slug = $1", slug).
		Scan(&auditOrg, &auditAction); err != nil {
		t.Fatalf("the audit record did not survive the purge: %v", err)
	}
	srv.Close()
}

// TestArchivingRemovesASpaceFromTheDirectory. Archiving has to mean something
// or it is a column nobody reads; what it means is "stop listing this", and
// deliberately nothing more — the space, its members and its history survive
// and its own URL still works.
func TestArchivingRemovesASpaceFromTheDirectory(t *testing.T) {
	srv, _, admin, _ := custodyServer(t)
	slug, owner, _, _ := privateSpace(t, srv)

	// The owner sees it in the directory because they are a member of it: a
	// private space is listed to the people inside it and to nobody else.
	if !directoryLists(t, srv, owner, slug) {
		t.Fatal("an org-visible space is missing from the directory before archiving")
	}

	if got, err := requestStatus(srv, "PATCH", custodyPath+"/spaces/"+slug, `{"archived":true}`, admin); err != nil || got != http.StatusNoContent {
		t.Fatalf("archive = %d (%v), want 204", got, err)
	}
	if directoryLists(t, srv, owner, slug) {
		t.Fatal("an archived space is still listed in the org directory")
	}

	if got, err := requestStatus(srv, "PATCH", custodyPath+"/spaces/"+slug, `{"archived":false}`, admin); err != nil || got != http.StatusNoContent {
		t.Fatalf("unarchive = %d (%v), want 204", got, err)
	}
	if !directoryLists(t, srv, owner, slug) {
		t.Fatal("un-archiving did not restore the space to the directory")
	}
}

func directoryLists(t *testing.T, srv *httptest.Server, cookie *http.Cookie, slug string) bool {
	t.Helper()
	req, _ := http.NewRequest("GET", srv.URL+"/api/orgs/"+store.DefaultOrgSlug+"/spaces", nil)
	req.AddCookie(cookie)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	return strings.Contains(string(raw), `"`+slug+`"`)
}

// TestOrgRevokeClosesASocketOnAnotherReplica is the cross-replica half of
// revocation. Hub.DisconnectSpaceMember only reaches the process it runs in,
// and revokeChannel is keyed by session token and fires on logout alone, so
// without parley_member_revoke a revoked member keeps a live, authenticated
// socket on every other replica until that connection's revalidation tick
// notices — at most hub's maxRevalidate, 30s. Asserting inside
// revokeAssertWindow is what separates the fanout from that backstop.
func TestOrgRevokeClosesASocketOnAnotherReplica(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)

	_, member, sessionID := setupSession(t, srvA, "Revoked Member Space")
	_, me := doJSON(t, srvA, "GET", "/api/me", "", member)
	memberID, _ := me["id"].(string)
	if memberID == "" {
		t.Fatalf("no member id: %v", me)
	}
	admin, adminID := signupWithID(t, srvA, "Admin")
	makeOrgAdmin(t, testDBPool(t), adminID)

	waitReady(t, srvB, true, 10*time.Second)
	wsB, _, err := dialWS(t, srvB, sessionID, member, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer wsB.Close()
	consumePresenceFrames(t, wsB)

	// The revoke is served by A, which holds none of this member's sockets.
	if got, err := requestStatus(srvA, "DELETE", custodyPath+"/members/"+memberID, "", admin); err != nil || got != http.StatusNoContent {
		t.Fatalf("revoke on A = %d (%v), want 204", got, err)
	}

	awaitRevoked(t, wsB, "an org revoke served by instance A never closed the socket held by instance B")
}

// TestAnOrgRevokeSparesSpacesInAnotherOrg is the blast radius of a revoke. The
// revoke removes membership in one org's spaces, so the disconnect must reach
// exactly those sockets. A user who also belongs to a space in a second org is
// still a member there, and closing that socket too would throw them out of a
// room they still have every right to be in — including when the revoke is
// pre-emptive and they were never in the revoking org at all.
func TestAnOrgRevokeSparesSpacesInAnotherOrg(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, _ := custodyServer(t)

	fac := signup(t, srv, "Fay")
	member, memberID := signupWithID(t, srv, "Mel")
	sessionHere := spaceWithMember(t, srv, fac, member, "Revoked Org Space")
	sessionElsewhere := spaceWithMember(t, srv, fac, member, "Other Org Space")

	// Move the second space into a second org, where the revoke has no reach.
	var otherOrg string
	other := "other-" + randomSlugSuffix(t)
	if err := pool.QueryRow(ctx,
		"insert into orgs (slug, name, claim_value) values ($1, 'Other', $1) returning id", other).Scan(&otherOrg); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx,
		"update spaces set org_id = $1 where id = (select space_id from sessions where id = $2)",
		otherOrg, sessionElsewhere); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx,
		"insert into org_members (org_id, user_id, role) values ($1, $2, 'member') on conflict do nothing",
		otherOrg, memberID); err != nil {
		t.Fatal(err)
	}

	wsHere, _, err := dialWS(t, srv, sessionHere, member, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer wsHere.Close()
	consumePresenceFrames(t, wsHere)
	wsElsewhere, _, err := dialWS(t, srv, sessionElsewhere, member, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer wsElsewhere.Close()
	consumePresenceFrames(t, wsElsewhere)

	if got, err := requestStatus(srv, "DELETE", custodyPath+"/members/"+memberID, "", admin); err != nil || got != http.StatusNoContent {
		t.Fatalf("revoke = %d (%v), want 204", got, err)
	}

	awaitRevoked(t, wsHere, "a revoke from this org left the socket in this org open")
	awaitStillOpen(t, wsElsewhere, "a revoke from one org closed the socket held in another org")
}

// spaceWithMember creates a space owned by fac, joins member to it, and returns
// the id of a session inside it.
func spaceWithMember(t *testing.T, srv *httptest.Server, fac, member *http.Cookie, name string) string {
	t.Helper()
	_, sp := createSpace(t, srv, name+" "+randomSlugSuffix(t), fac)
	slug, _ := sp["slug"].(string)
	code, _ := sp["passcode"].(string)
	if resp := joinSpace(t, srv, slug, member, code); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("join %s: %d", slug, resp.StatusCode)
	}
	resp, sess := createSession(t, srv, slug, "poker", "Sprint", fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create session in %s: %d %v", slug, resp.StatusCode, sess)
	}
	id, _ := sess["id"].(string)
	if id == "" {
		t.Fatalf("no session id: %v", sess)
	}
	return id
}

// awaitStillOpen is the inverse of awaitRevoked: it reads for long enough that
// a disconnect aimed at this socket would have arrived, and fails if one did.
// Frames are fine — a close is not.
func awaitStillOpen(t *testing.T, ws *websocket.Conn, where string) {
	t.Helper()
	ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		_, _, err := ws.ReadMessage()
		if err == nil {
			continue
		}
		var closeErr *websocket.CloseError
		if errors.As(err, &closeErr) {
			t.Fatalf("%s: socket closed with %d", where, closeErr.Code)
		}
		return // a read deadline, which is the socket still being open
	}
}

// auditRead reads the custody audit log as raw JSON objects, for the same
// reason custodyList does: the keys a handler wrote, not the struct it meant.
func auditRead(t *testing.T, srv *httptest.Server, path string, cookie *http.Cookie) (int, []map[string]json.RawMessage) {
	t.Helper()
	req, _ := http.NewRequest("GET", srv.URL+path, nil)
	req.AddCookie(cookie)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var entries []map[string]json.RawMessage
	json.NewDecoder(resp.Body).Decode(&entries)
	return resp.StatusCode, entries
}

func TestTheAuditLogCarriesOnlyTheAllowListAndOutlivesTheSpace(t *testing.T) {
	srv, _, admin, _ := custodyServer(t)
	slug, _, _, _ := privateSpace(t, srv)
	if got, err := requestStatus(srv, "DELETE", custodyPath+"/spaces/"+slug, "", admin); err != nil || got != http.StatusNoContent {
		t.Fatalf("delete = %d (%v), want 204", got, err)
	}

	status, entries := auditRead(t, srv, custodyPath+"/audit", admin)
	if status != http.StatusOK || len(entries) == 0 {
		t.Fatalf("audit = %d with %d entries, want 200 and the delete", status, len(entries))
	}
	allowed := map[string]bool{"id": true, "createdAt": true, "actorName": true, "action": true, "spaceSlug": true, "detail": true}
	for _, e := range entries {
		for key := range e {
			if !allowed[key] {
				t.Errorf("an audit entry carries %q, which is not on the allow-list", key)
			}
		}
	}
	first := entries[0]
	if string(first["action"]) != `"space.delete"` || string(first["spaceSlug"]) != `"`+slug+`"` || string(first["actorName"]) != `"Admin"` {
		t.Errorf("newest entry = %v, want space.delete of %s by Admin — the stored slug outlives the space", first, slug)
	}
}

func TestTheAuditLogPagesAndRejectsGarbage(t *testing.T) {
	srv, pool, admin, _ := custodyServer(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		insert into org_audit_log (org_id, org_slug, actor_id, action, created_at)
		select o.id, o.slug, null, 'test.page', now() - make_interval(secs => g)
		from orgs o, generate_series(1, 3) g where o.slug = $1`, store.DefaultOrgSlug); err != nil {
		t.Fatal(err)
	}
	status, page := auditRead(t, srv, custodyPath+"/audit?limit=2", admin)
	if status != http.StatusOK || len(page) != 2 {
		t.Fatalf("first page = %d with %d entries, want 2", status, len(page))
	}
	if string(page[0]["actorName"]) != "null" {
		t.Errorf("an actor-less record names %s, want null", page[0]["actorName"])
	}
	var last, lastID string
	json.Unmarshal(page[1]["createdAt"], &last)
	json.Unmarshal(page[1]["id"], &lastID)
	status, older := auditRead(t, srv, custodyPath+"/audit?limit=2&before="+url.QueryEscape(last)+"&beforeId="+lastID, admin)
	if status != http.StatusOK || len(older) != 1 || string(older[0]["id"]) == string(page[1]["id"]) {
		t.Fatalf("older page = %d with %d entries, want exactly the one older record", status, len(older))
	}
	for _, q := range []string{"?limit=0", "?limit=101", "?limit=x", "?before=yesterday",
		"?before=2026-01-01T00:00:00Z", "?before=2026-01-01T00:00:00Z&beforeId=nope", "?beforeId=" + lastID} {
		if got, _ := requestStatus(srv, "GET", custodyPath+"/audit"+q, "", admin); got != http.StatusBadRequest {
			t.Errorf("audit%s = %d, want 400", q, got)
		}
	}
}

// TestAnotherOrgsAdminReadsNoneOfThisLog: org B's admin is refused this org's
// log outright, and their own log holds none of this org's records.
func TestAnotherOrgsAdminReadsNoneOfThisLog(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, _ := custodyServer(t)
	slug, _, _, _ := privateSpace(t, srv)
	if got, _ := requestStatus(srv, "DELETE", custodyPath+"/spaces/"+slug, "", admin); got != http.StatusNoContent {
		t.Fatalf("delete = %d", got)
	}

	other := "other-" + randomSlugSuffix(t)
	var otherOrg string
	if err := pool.QueryRow(ctx,
		"insert into orgs (slug, name, claim_value) values ($1, 'Other', $1) returning id", other).Scan(&otherOrg); err != nil {
		t.Fatal(err)
	}
	b, bID := signupWithID(t, srv, "Bea")
	if _, err := pool.Exec(ctx, "insert into org_members (org_id, user_id, role) values ($1, $2, 'admin')", otherOrg, bID); err != nil {
		t.Fatal(err)
	}
	if got, _ := requestStatus(srv, "GET", custodyPath+"/audit", "", b); got != http.StatusForbidden {
		t.Errorf("another org's admin on this org's log = %d, want 403 (a plain member here)", got)
	}
	status, entries := auditRead(t, srv, "/api/orgs/"+other+"/admin/audit", b)
	if status != http.StatusOK || len(entries) != 0 {
		t.Errorf("org B's own log = %d with %d entries, want 200 and none of org A's records", status, len(entries))
	}
}

// TestAuditPagingSkipsNoTies: records written in one transaction share a
// created_at, so a cursor on the timestamp alone loses whichever fall across
// a page boundary.
func TestAuditPagingSkipsNoTies(t *testing.T) {
	srv, pool, admin, _ := custodyServer(t)
	if _, err := pool.Exec(context.Background(), `
		insert into org_audit_log (org_id, org_slug, action, created_at)
		select o.id, o.slug, 'test.tie', '2026-01-01T00:00:00Z'
		from orgs o, generate_series(1, 5) where o.slug = $1`, store.DefaultOrgSlug); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	q := custodyPath + "/audit?limit=2"
	for pages := 0; pages < 5; pages++ {
		status, page := auditRead(t, srv, q, admin)
		if status != http.StatusOK {
			t.Fatalf("page = %d", status)
		}
		for _, e := range page {
			var id string
			json.Unmarshal(e["id"], &id)
			if seen[id] {
				t.Errorf("record %s came back twice", id)
			}
			seen[id] = true
		}
		if len(page) < 2 {
			break
		}
		var ts, id string
		json.Unmarshal(page[len(page)-1]["createdAt"], &ts)
		json.Unmarshal(page[len(page)-1]["id"], &id)
		q = custodyPath + "/audit?limit=2&before=" + url.QueryEscape(ts) + "&beforeId=" + id
	}
	if len(seen) != 5 {
		t.Errorf("paged through %d of 5 tied records", len(seen))
	}
}

// TestAuditRedactsSessionIDsFromOldPluginActions: plugin.action rows written
// before the writer stopped recording the path carry a session id, and custody
// is management without access (gotcha 26).
func TestAuditRedactsSessionIDsFromOldPluginActions(t *testing.T) {
	srv, pool, admin, _ := custodyServer(t)
	if _, err := pool.Exec(context.Background(), `
		insert into org_audit_log (org_id, org_slug, action, detail)
		select id, slug, 'plugin.action', 'retro POST /api/sessions/6f1c2a4e-1b2c-4d5e-8f90-123456789abc/actions/reveal'
		from orgs where slug = $1`, store.DefaultOrgSlug); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("GET", srv.URL+custodyPath+"/audit", nil)
	req.AddCookie(admin)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if strings.Contains(string(body), "6f1c2a4e") || !strings.Contains(string(body), "retro POST /actions/reveal") {
		t.Errorf("audit body = %s, want the action without its session id", body)
	}
}

// TestAuditRetentionSettingRoundTripsAndIsAudited: the setting reads as raw
// JSON with one key, accepts only the four choices, and every change leaves a
// record naming both values.
func TestAuditRetentionSettingRoundTripsAndIsAudited(t *testing.T) {
	srv, pool, admin, _ := custodyServer(t)
	t.Cleanup(func() {
		pool.Exec(context.Background(), "update orgs set audit_retention_days = null where slug = $1", store.DefaultOrgSlug)
	})
	read := func() map[string]json.RawMessage {
		t.Helper()
		req, _ := http.NewRequest("GET", srv.URL+custodyPath+"/audit/settings", nil)
		req.AddCookie(admin)
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("settings = %d, want 200", resp.StatusCode)
		}
		var got map[string]json.RawMessage
		json.NewDecoder(resp.Body).Decode(&got)
		for key := range got {
			if key != "retentionDays" {
				t.Errorf("the settings carry %q, which is not on the allow-list", key)
			}
		}
		return got
	}
	if got := string(read()["retentionDays"]); got != "null" {
		t.Fatalf("default retentionDays = %s, want null (forever)", got)
	}
	for _, body := range []string{`{"retentionDays":7}`, `{"retentionDays":0}`, `{"retentionDays":-30}`,
		`{"retentionDays":"30"}`, `{"retentionDays":30,"x":1}`, ``, `{}`} {
		if got, _ := requestStatus(srv, "PATCH", custodyPath+"/audit/settings", body, admin); got != http.StatusBadRequest {
			t.Errorf("PATCH %q = %d, want 400", body, got)
		}
	}
	if got, _ := requestStatus(srv, "PATCH", custodyPath+"/audit/settings", `{"retentionDays":90}`, admin); got != http.StatusOK {
		t.Fatalf("PATCH 90 = %d, want 200", got)
	}
	if got := string(read()["retentionDays"]); got != "90" {
		t.Errorf("retentionDays = %s after setting 90", got)
	}
	if got, _ := requestStatus(srv, "PATCH", custodyPath+"/audit/settings", `{"retentionDays":null}`, admin); got != http.StatusOK {
		t.Fatalf("PATCH null = %d, want 200", got)
	}
	_, entries := auditRead(t, srv, custodyPath+"/audit?limit=2", admin)
	if len(entries) != 2 ||
		string(entries[0]["action"]) != `"audit.retention_changed"` || string(entries[0]["detail"]) != `"90 days to forever"` ||
		string(entries[1]["action"]) != `"audit.retention_changed"` || string(entries[1]["detail"]) != `"forever to 90 days"` {
		t.Errorf("newest records = %v, want both retention changes with old and new values", entries)
	}
}

// TestAnotherOrgsAdminCannotTouchThisRetention: org B's admin is refused this
// org's setting, and changing their own leaves this org's untouched.
func TestAnotherOrgsAdminCannotTouchThisRetention(t *testing.T) {
	ctx := context.Background()
	srv, pool, _, _ := custodyServer(t)
	other := "other-" + randomSlugSuffix(t)
	var otherOrg string
	if err := pool.QueryRow(ctx,
		"insert into orgs (slug, name, claim_value) values ($1, 'Other', $1) returning id", other).Scan(&otherOrg); err != nil {
		t.Fatal(err)
	}
	b, bID := signupWithID(t, srv, "Bea")
	if _, err := pool.Exec(ctx, "insert into org_members (org_id, user_id, role) values ($1, $2, 'admin')", otherOrg, bID); err != nil {
		t.Fatal(err)
	}
	for _, m := range []string{"GET", "PATCH"} {
		if got, _ := requestStatus(srv, m, custodyPath+"/audit/settings", `{"retentionDays":30}`, b); got != http.StatusForbidden {
			t.Errorf("%s another org's retention = %d, want 403", m, got)
		}
	}
	if got, _ := requestStatus(srv, "PATCH", "/api/orgs/"+other+"/admin/audit/settings", `{"retentionDays":30}`, b); got != http.StatusOK {
		t.Fatalf("org B on its own retention = %d, want 200", got)
	}
	var days *int
	if err := pool.QueryRow(ctx, "select audit_retention_days from orgs where slug = $1", store.DefaultOrgSlug).Scan(&days); err != nil {
		t.Fatal(err)
	}
	if days != nil {
		t.Errorf("org B's change set the default org's retention to %d", *days)
	}
}

// auditDetails returns the detail of every record of one action by one actor
// whose space slug or detail mentions `about`, so tests sharing a database
// cannot see each other's rows.
func auditDetails(t *testing.T, pool *pgxpool.Pool, action, actorID, about string) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `
		select coalesce(detail, '') from org_audit_log
		where action = $1 and actor_id = $2 and (space_slug = $3 or detail like '%' || $3 || '%')`,
		action, actorID, about)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			t.Fatal(err)
		}
		out = append(out, d)
	}
	return out
}

func wantAudit(t *testing.T, pool *pgxpool.Pool, action, actorID, about string, want ...string) {
	t.Helper()
	got := auditDetails(t, pool, action, actorID, about)
	if len(got) != len(want) || (len(want) == 1 && got[0] != want[0]) {
		t.Fatalf("%s records = %q, want %q", action, got, want)
	}
}

func TestCustodySpaceChangesAreAudited(t *testing.T) {
	srv, pool, admin, adminID := custodyServer(t)
	slug, owner, _, _ := privateSpace(t, srv)
	_, before := doJSON(t, srv, "GET", "/api/orgs/"+store.DefaultOrgSlug+"/spaces/"+slug, "", owner)
	oldName, _ := before["name"].(string)
	if oldName == "" {
		t.Fatalf("could not read the space name: %v", before)
	}

	refusals := []string{`{"name":"  "}`, `{"visibility":"org"}`, `{"archived":"yes"}`}
	for _, body := range refusals {
		if got, _ := requestStatus(srv, "PATCH", custodyPath+"/spaces/"+slug, body, admin); got == http.StatusNoContent {
			t.Fatalf("PATCH %s was accepted", body)
		}
	}
	for _, action := range []string{"space.rename", "space.visibility", "space.archive", "space.unarchive"} {
		wantAudit(t, pool, action, adminID, slug)
	}

	patch := func(body string) {
		t.Helper()
		if got, err := requestStatus(srv, "PATCH", custodyPath+"/spaces/"+slug, body, admin); err != nil || got != http.StatusNoContent {
			t.Fatalf("PATCH %s = %d (%v), want 204", body, got, err)
		}
	}
	archivedAt := func() *time.Time {
		t.Helper()
		var at *time.Time
		if err := pool.QueryRow(context.Background(), "select archived_at from spaces where slug = $1", slug).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}

	// No-ops change nothing and record nothing: the space is already private,
	// already unarchived, and keeps its name.
	patch(`{"visibility":"private"}`)
	patch(`{"archived":false}`)
	patch(`{"name":"` + oldName + `"}`)
	for _, action := range []string{"space.rename", "space.visibility", "space.unarchive"} {
		wantAudit(t, pool, action, adminID, slug)
	}

	patch(`{"name":"Renamed Room"}`)
	wantAudit(t, pool, "space.rename", adminID, slug, oldName+" to Renamed Room")
	patch(`{"archived":true}`)
	wantAudit(t, pool, "space.archive", adminID, slug, "")
	first := archivedAt()
	patch(`{"archived":true}`)
	wantAudit(t, pool, "space.archive", adminID, slug, "")
	if again := archivedAt(); first == nil || again == nil || !again.Equal(*first) {
		t.Fatalf("re-archiving moved archived_at from %v to %v", first, again)
	}
	patch(`{"archived":false}`)
	wantAudit(t, pool, "space.unarchive", adminID, slug, "")

	// visibility only ever narrows under custody, so make it org-visible
	// directly to have something to narrow.
	if _, err := pool.Exec(context.Background(), "update spaces set visibility = 'org' where slug = $1", slug); err != nil {
		t.Fatal(err)
	}
	patch(`{"visibility":"private"}`)
	wantAudit(t, pool, "space.visibility", adminID, slug, "private")
}

func TestCustodyMemberChangesAreAudited(t *testing.T) {
	srv, pool, admin, adminID := custodyServer(t)
	slug, _, ownerID, passcode := privateSpace(t, srv)

	// Refusals first: none of them may leave a record.
	if resp, body := custodyDo(t, srv, "POST", "/members/"+adminID+"/role", `{"role":"member"}`, admin); resp.StatusCode != http.StatusConflict {
		t.Fatalf("demoting the last admin = %d (%v)", resp.StatusCode, body)
	}
	if resp, body := doJSON(t, srv, "DELETE", custodyPath+"/members/"+ownerID, "", admin); resp.StatusCode != http.StatusConflict {
		t.Fatalf("stranding revoke = %d (%v)", resp.StatusCode, body)
	}
	if resp, body := custodyDo(t, srv, "POST", "/members/"+ownerID+"/restore", "", admin); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("restoring an active member = %d (%v)", resp.StatusCode, body)
	}
	wantAudit(t, pool, "member.role", adminID, adminID)
	wantAudit(t, pool, "member.revoke", adminID, ownerID)
	wantAudit(t, pool, "member.restore", adminID, ownerID)

	if resp, body := custodyDo(t, srv, "POST", "/members/"+ownerID+"/role", `{"role":"admin"}`, admin); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("promote = %d (%v)", resp.StatusCode, body)
	}
	wantAudit(t, pool, "member.role", adminID, ownerID, ownerID+" to admin")
	if resp, body := custodyDo(t, srv, "POST", "/members/"+ownerID+"/role", `{"role":"admin"}`, admin); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("same-role set = %d (%v)", resp.StatusCode, body)
	}
	wantAudit(t, pool, "member.role", adminID, ownerID, ownerID+" to admin")

	second, _ := signupWithID(t, srv, "Second")
	custodyJoin(t, srv, slug, passcode, second)
	if resp, body := doJSON(t, srv, "DELETE", custodyPath+"/members/"+ownerID, "", admin); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke = %d (%v)", resp.StatusCode, body)
	}
	wantAudit(t, pool, "member.revoke", adminID, ownerID, ownerID)
	if resp, body := doJSON(t, srv, "DELETE", custodyPath+"/members/"+ownerID, "", admin); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("re-revoke = %d (%v)", resp.StatusCode, body)
	}
	wantAudit(t, pool, "member.revoke", adminID, ownerID, ownerID)

	if resp, body := custodyDo(t, srv, "POST", "/members/"+ownerID+"/restore", "", admin); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("restore = %d (%v)", resp.StatusCode, body)
	}
	wantAudit(t, pool, "member.restore", adminID, ownerID, ownerID)
}

// TestCustodyListsSayProtectedAndActivityWithoutThePasscode pins the members'
// space count and last seen, the spaces' protected flag, and that the passcode
// itself appears in neither response.
func TestCustodyListsSayProtectedAndActivityWithoutThePasscode(t *testing.T) {
	ctx := context.Background()
	srv, pool, admin, adminID := custodyServer(t)
	slug, owner, ownerID, passcode := privateSpace(t, srv)
	resp, open := createSpace(t, srv, "Open "+randomSlugSuffix(t), owner)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d: %v", resp.StatusCode, open)
	}
	openSlug := open["slug"].(string)
	if _, err := pool.Exec(ctx, "update spaces set passcode = '' where slug = $1", openSlug); err != nil {
		t.Fatal(err)
	}
	seen := time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)
	if _, err := pool.Exec(ctx, `update members set last_seen_at = $1::timestamptz - interval '1 day'
		where user_id = $2 and space_id = (select id from spaces where slug = $3)`, seen, ownerID, slug); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `update members set last_seen_at = $1
		where user_id = $2 and space_id = (select id from spaces where slug = $3)`, seen, ownerID, openSlug); err != nil {
		t.Fatal(err)
	}
	// A third space of the owner's lives in another org and was seen later:
	// it counts for neither the space count nor last seen here.
	resp, far := createSpace(t, srv, "Far "+randomSlugSuffix(t), owner)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d: %v", resp.StatusCode, far)
	}
	if _, err := pool.Exec(ctx, `with o as (insert into orgs (slug, name, claim_value) values ($1, 'Other', $1) returning id)
		update spaces set org_id = (select id from o) where slug = $2`, "other-"+randomSlugSuffix(t), far["slug"]); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `update members set last_seen_at = $1::timestamptz + interval '1 day'
		where user_id = $2 and space_id = (select id from spaces where slug = $3)`, seen, ownerID, far["slug"]); err != nil {
		t.Fatal(err)
	}

	for _, path := range []string{"/spaces", "/members"} {
		req, _ := http.NewRequest("GET", srv.URL+custodyPath+path, nil)
		req.AddCookie(admin)
		r, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		if r.StatusCode != http.StatusOK {
			t.Fatalf("GET %s = %d", path, r.StatusCode)
		}
		if passcode == "" || strings.Contains(string(raw), passcode) || strings.Contains(string(raw), "passcode") {
			t.Fatalf("GET %s carries passcode material (passcode %q): %s", path, passcode, raw)
		}
		var rows []map[string]json.RawMessage
		if err := json.Unmarshal(raw, &rows); err != nil {
			t.Fatal(err)
		}
		got := map[string]string{}
		for _, row := range rows {
			if path == "/spaces" {
				var s string
				json.Unmarshal(row["slug"], &s)
				got[s] = string(row["protected"])
			} else {
				var id string
				json.Unmarshal(row["userId"], &id)
				var at *time.Time
				json.Unmarshal(row["lastSeenAt"], &at)
				last := "null"
				if at != nil {
					last = at.UTC().Format(time.RFC3339)
				}
				got[id] = string(row["spaceCount"]) + " " + last
			}
		}
		if path == "/spaces" {
			if got[slug] != "true" || got[openSlug] != "false" {
				t.Errorf("protected: %s = %s, %s = %s; want true, false", slug, got[slug], openSlug, got[openSlug])
			}
		} else {
			if want := "2 2026-03-04T05:06:07Z"; got[ownerID] != want {
				t.Errorf("owner row = %s, want %s", got[ownerID], want)
			}
			if want := "0 null"; got[adminID] != want {
				t.Errorf("admin row = %s, want %s: the admin is in no space", got[adminID], want)
			}
		}
	}
}

// TestCustodyListsRefuseAPlainMember: the new fields ride the same routes, and
// a member who is not an admin is refused both as before.
func TestCustodyListsRefuseAPlainMember(t *testing.T) {
	srv, _, _, _ := custodyServer(t)
	_, owner, _, _ := privateSpace(t, srv)
	for _, path := range []string{"/spaces", "/members"} {
		if got, err := requestStatus(srv, "GET", custodyPath+path, "", owner); err != nil || got != http.StatusForbidden {
			t.Errorf("a plain member on GET %s = %d (%v), want 403", path, got, err)
		}
	}
}
