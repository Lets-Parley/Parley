package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/store"
)

// enrollEnv is one org B with a protected space in it, an admin of B, and two
// servers over one database: open mode to make people, OIDC mode to enroll.
type enrollEnv struct {
	pool                   *pgxpool.Pool
	open, fed              *httptest.Server
	org, orgID, slug, code string
	admin                  *http.Cookie
	adminID                string
}

func newEnrollEnv(t *testing.T, selfService bool) *enrollEnv {
	t.Helper()
	e := &enrollEnv{pool: testPool(t)}
	e.open = testServerWith(t, e.pool, Options{AllowedOrigin: testOrigin})
	e.fed = testServerWith(t, e.pool, Options{AllowedOrigin: testOrigin, AuthMode: ModeOIDC})
	e.admin, e.adminID = e.person(t, "B Admin")
	_, e.org = otherOrgAdmin(t, e.pool, e.adminID, !selfService)
	if err := e.pool.QueryRow(context.Background(), "select id from orgs where slug = $1", e.org).Scan(&e.orgID); err != nil {
		t.Fatal(err)
	}
	resp, sp := doJSON(t, e.open, "POST", "/api/spaces", `{"name":"Kickoff `+randomSlugSuffix(t)+`","org":"`+e.org+`"}`, e.admin)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create space in org B = %d %v", resp.StatusCode, sp)
	}
	e.slug, e.code = sp["slug"].(string), sp["passcode"].(string)
	if len(e.code) != 8 {
		t.Fatalf("new space code %q, want 8 characters", e.code)
	}
	return e
}

// person makes an account and gives it a provider identity, because an OIDC
// instance refuses a session that has none.
func (e *enrollEnv) person(t *testing.T, name string) (*http.Cookie, string) {
	t.Helper()
	c, id := signupWithID(t, e.open, name)
	if _, err := e.pool.Exec(context.Background(),
		"update users set issuer = 'https://idp.example.test', subject = id::text where id = $1", id); err != nil {
		t.Fatal(err)
	}
	return c, id
}

func (e *enrollEnv) enroll(t *testing.T, body string, c *http.Cookie) (int, string) {
	t.Helper()
	return rawPost(t, e.fed, "/api/orgs/"+e.org+"/spaces/"+e.slug+"/enroll", body, c)
}

func (e *enrollEnv) handle(t *testing.T, code string) string {
	t.Helper()
	resp, body := mintHandle(t, e.fed, e.org, e.slug, code)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint = %d %v", resp.StatusCode, body)
	}
	return body["handle"].(string)
}

// rows reports the person's org_members row: present, revoked, enrolled_via.
func (e *enrollEnv) row(t *testing.T, userID string) (present, revoked bool, via string) {
	t.Helper()
	var v *string
	err := e.pool.QueryRow(context.Background(),
		"select revoked_at is not null, enrolled_via from org_members where org_id = $1 and user_id = $2",
		e.orgID, userID).Scan(&revoked, &v)
	if err != nil {
		return false, false, ""
	}
	if v != nil {
		via = *v
	}
	return true, revoked, via
}

func (e *enrollEnv) seated(t *testing.T, userID string) bool {
	t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), `
		select count(*) from members m join spaces sp on sp.id = m.space_id
		where sp.org_id = $1 and sp.slug = $2 and m.user_id = $3`, e.orgID, e.slug, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n == 1
}

func (e *enrollEnv) currentCode(t *testing.T) string {
	t.Helper()
	var code string
	if err := e.pool.QueryRow(context.Background(),
		"select passcode from spaces where org_id = $1 and slug = $2", e.orgID, e.slug).Scan(&code); err != nil {
		t.Fatal(err)
	}
	return code
}

// A signed-in non-member with a valid code joins the org and the space, and
// the audit row names the space but never the code.
func TestInviteEnrollsANonMember(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")

	// Before: the join door answers as for any outsider.
	if got, _ := rawPost(t, e.fed, "/api/orgs/"+e.org+"/spaces/"+e.slug+"/join", `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("join as an outsider = %d, want 404", got)
	}
	if got, body := e.enroll(t, `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNoContent {
		t.Fatalf("enroll with the code = %d %s, want 204", got, body)
	}
	if present, revoked, via := e.row(t, adaID); !present || revoked || via != "invite" {
		t.Fatalf("org row = %v revoked %v via %q, want an active invite row", present, revoked, via)
	}
	if !e.seated(t, adaID) {
		t.Fatal("not seated in the space")
	}
	var detail string
	if err := e.pool.QueryRow(context.Background(),
		"select detail from org_audit_log where org_id = $1 and action = 'member.enroll' and actor_id = $2",
		e.orgID, adaID).Scan(&detail); err != nil {
		t.Fatalf("no member.enroll audit row: %v", err)
	}
	if detail != "via space "+e.slug || strings.Contains(detail, e.code) {
		t.Fatalf("audit detail = %q", detail)
	}

	// A handle minted from the same code enrolls the next person.
	bo, boID := e.person(t, "Bo")
	if got, body := e.enroll(t, `{"handle":"`+e.handle(t, e.code)+`","room":true}`, bo); got != http.StatusNoContent {
		t.Fatalf("enroll with a handle = %d %s", got, body)
	}
	if _, _, via := e.row(t, boID); via != "invite" || !e.seated(t, boID) {
		t.Fatalf("handle enroll: via %q seated %v", via, e.seated(t, boID))
	}
}

// A revoked person is refused with code or handle, stays revoked, and the
// handle is spent anyway.
func TestInviteDoesNotUndoARevocation(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")
	if got, _ := e.enroll(t, `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNoContent {
		t.Fatalf("first enroll = %d", got)
	}
	if got, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org+"/admin/members/"+adaID, "", e.admin); got != http.StatusNoContent {
		t.Fatalf("revoke = %d", got)
	}
	code := e.currentCode(t)
	if got, body := e.enroll(t, `{"passcode":"`+code+`"}`, ada); got != http.StatusNotFound || !strings.Contains(body, "no such org") {
		t.Fatalf("revoked enroll with the code = %d %s, want 404 no such org", got, body)
	}
	h := e.handle(t, code)
	if got, _ := e.enroll(t, `{"handle":"`+h+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("revoked enroll with a handle = %d, want 404", got)
	}
	if _, revoked, _ := e.row(t, adaID); !revoked || e.seated(t, adaID) {
		t.Fatalf("revoked %v seated %v, want revoked and not seated", revoked, e.seated(t, adaID))
	}
	var left int
	if err := e.pool.QueryRow(context.Background(), "select count(*) from space_invite_handles where token_hash = $1", mustHash(t, h)).Scan(&left); err != nil || left != 0 {
		t.Fatalf("refused handle rows left = %d (%v), want 0", left, err)
	}
}

func errField(t *testing.T, body, field string) string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		t.Fatalf("body %q: %v", body, err)
	}
	v, _ := m[field].(string)
	return v
}

// Each answer the invite page branches on carries a stable code, through the
// real /join and /enroll routes, and the preview names the org only once the
// credential checks out.
func TestEnrollErrorCodes(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, _ := e.person(t, "Ada")
	var orgName string
	if err := e.pool.QueryRow(context.Background(), "select name from orgs where id = $1", e.orgID).Scan(&orgName); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name, path, body string
		status           int
		code             string
	}{
		{"outsider at the join door", "/join", `{"passcode":"` + e.code + `"}`, http.StatusNotFound, "not_org_member"},
		{"wrong code", "/enroll", `{"passcode":"WRONG234","preview":true}`, http.StatusForbidden, "join_code_mismatch"},
		{"expired handle, no code", "/enroll", `{"handle":"gone-` + randomSlugSuffix(t) + `"}`, http.StatusForbidden, "invite_expired"},
		{"expired handle preview", "/enroll", `{"handle":"gone-` + randomSlugSuffix(t) + `","preview":true}`, http.StatusForbidden, "invite_expired"},
	}
	for _, c := range cases {
		got, body := rawPost(t, e.fed, "/api/orgs/"+e.org+"/spaces/"+e.slug+c.path, c.body, ada)
		if got != c.status || errField(t, body, "code") != c.code {
			t.Errorf("%s = %d %s, want %d %s", c.name, got, body, c.status, c.code)
		}
		if strings.Contains(body, orgName) {
			t.Errorf("%s named the org before the credential checked out: %s", c.name, body)
		}
	}
	got, body := e.enroll(t, `{"passcode":"`+e.code+`","preview":true}`, ada)
	if got != http.StatusOK || !strings.Contains(body, `"name":"`+orgName+`"`) {
		t.Fatalf("preview = %d %s, want 200 naming %q", got, body, orgName)
	}
	if got, _ := rawPost(t, e.fed, "/api/orgs/"+e.org+"/spaces/"+e.slug+"/join", `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("preview joined: join afterwards = %d, want still 404", got)
	}
}

// A preview writes nothing: three of them leave the handle, the org's cap,
// the audit log and org_members exactly as they were, and the same handle
// still enrolls afterwards.
func TestEnrollPreviewWritesNothing(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")
	h := e.handle(t, e.code)
	ctx := context.Background()
	count := func(q string, args ...any) int {
		t.Helper()
		var n int
		if err := e.pool.QueryRow(ctx, q, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	type rows struct{ handles, cap, audit, members int }
	snap := func() rows {
		return rows{
			count("select count(*) from space_invite_handles h join spaces sp on sp.id = h.space_id where sp.org_id = $1", e.orgID),
			count("select count(*) from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID)),
			count("select count(*) from org_audit_log where org_id = $1 and action = 'member.enroll'", e.orgID),
			count("select count(*) from org_members where org_id = $1 and user_id = $2", e.orgID, adaID),
		}
	}
	if got, want := snap(), (rows{handles: 1, cap: 0, audit: 0, members: 0}); got != want {
		t.Fatalf("before previews = %+v, want %+v", got, want)
	}
	for i := range 3 {
		if got, body := e.enroll(t, `{"handle":"`+h+`","preview":true}`, ada); got != http.StatusOK {
			t.Fatalf("preview %d = %d %s", i, got, body)
		}
	}
	if got, want := snap(), (rows{handles: 1, cap: 0, audit: 0, members: 0}); got != want {
		t.Fatalf("after three previews = %+v, want %+v", got, want)
	}
	if got, body := e.enroll(t, `{"handle":"`+h+`"}`, ada); got != http.StatusNoContent {
		t.Fatalf("enroll with the previewed handle = %d %s", got, body)
	}
	if got, want := snap(), (rows{handles: 0, cap: 1, audit: 1, members: 1}); got != want {
		t.Fatalf("after enrolling = %+v, want %+v", got, want)
	}
	if got, _ := rawPost(t, e.fed, "/api/orgs/"+e.org+"/spaces/"+e.slug+"/enroll", `{"passcode":"`+e.code+`","preview":true}`, nil); got != http.StatusUnauthorized {
		t.Fatalf("anonymous preview = %d, want 401", got)
	}
}

// A preview refused because the org's switch is off and one refused because
// the caller was revoked answer the same bytes, and neither names the org.
func TestEnrollPreviewRefusalsAreIdentical(t *testing.T) {
	const want = `{"error":"no such org","code":"enroll_refused"}`
	orgName := func(e *enrollEnv) string {
		var n string
		if err := e.pool.QueryRow(context.Background(), "select name from orgs where id = $1", e.orgID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	off := newEnrollEnv(t, false)
	ada, _ := off.person(t, "Ada")
	offStatus, offBody := off.enroll(t, `{"passcode":"`+off.code+`","preview":true}`, ada)
	offName := orgName(off) // read now: the next env resets the database

	self := newEnrollEnv(t, true)
	bob, bobID := self.person(t, "Bob")
	if got, _ := self.enroll(t, `{"passcode":"`+self.code+`"}`, bob); got != http.StatusNoContent {
		t.Fatalf("enroll Bob = %d", got)
	}
	if got, _ := requestStatus(self.fed, "DELETE", "/api/orgs/"+self.org+"/admin/members/"+bobID, "", self.admin); got >= 300 {
		t.Fatalf("revoke Bob = %d", got)
	}
	self.code = self.currentCode(t) // revoke rotated it
	revStatus, revBody := self.enroll(t, `{"passcode":"`+self.code+`","preview":true}`, bob)

	if offStatus != http.StatusNotFound || revStatus != http.StatusNotFound ||
		strings.TrimSpace(offBody) != want || strings.TrimSpace(revBody) != want {
		t.Fatalf("switch off = %d %q, revoked = %d %q, want both 404 %s", offStatus, offBody, revStatus, revBody, want)
	}
	if strings.Contains(offBody, offName) || strings.Contains(revBody, orgName(self)) {
		t.Fatal("a refused preview named the org")
	}
}

func mustHash(t *testing.T, h string) []byte {
	t.Helper()
	b, err := store.HashToken(h)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Revoking rotates the code of every protected space the person was in and
// kills that space's handles, so a second account with the old code gets the
// wrong-code answer.
func TestRevokeRotatesTheCodeAgainstASecondAccount(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")
	if got, _ := e.enroll(t, `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNoContent {
		t.Fatalf("enroll = %d", got)
	}
	stale := e.handle(t, e.code)
	if got, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org+"/admin/members/"+adaID, "", e.admin); got != http.StatusNoContent {
		t.Fatalf("revoke = %d", got)
	}
	if now := e.currentCode(t); now == e.code || len(now) != 8 {
		t.Fatalf("code after revoke = %q, was %q: want a new 8-character code", now, e.code)
	}
	var handles int
	if err := e.pool.QueryRow(context.Background(), `
		select count(*) from space_invite_handles h join spaces sp on sp.id = h.space_id
		where sp.org_id = $1 and sp.slug = $2`, e.orgID, e.slug).Scan(&handles); err != nil || handles != 0 {
		t.Fatalf("handles after revoke = %d (%v), want 0", handles, err)
	}
	alt, altID := e.person(t, "Ada Again")
	if got, _ := e.enroll(t, `{"passcode":"`+e.code+`"}`, alt); got != http.StatusForbidden {
		t.Fatalf("second account with the old code = %d, want 403", got)
	}
	if got, _ := e.enroll(t, `{"handle":"`+stale+`"}`, alt); got != http.StatusForbidden {
		t.Fatalf("second account with an old handle = %d, want 403", got)
	}
	if present, _, _ := e.row(t, altID); present {
		t.Fatal("second account was enrolled")
	}
}

// A handle from the join-code lookup, a six-character code and an open space
// seat nobody new: each answers like an org that does not enroll.
func TestWeakInvitesDoNotEnroll(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")

	resp, found := doJSON(t, e.fed, "POST", "/api/join-codes/lookup", `{"code":"`+e.code+`"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("lookup = %d %v", resp.StatusCode, found)
	}
	if got, _ := e.enroll(t, `{"handle":"`+found["handle"].(string)+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("enroll with a lookup handle = %d, want 404", got)
	}

	legacy := "K7M2QX"
	if _, err := e.pool.Exec(context.Background(), "update spaces set passcode = $3 where org_id = $1 and slug = $2", e.orgID, e.slug, legacy); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.enroll(t, `{"passcode":"`+legacy+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("enroll with a six-character code = %d, want 404", got)
	}
	if got, _ := e.enroll(t, `{"handle":"`+e.handle(t, legacy)+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("enroll with a six-character handle = %d, want 404", got)
	}

	if _, err := e.pool.Exec(context.Background(), "update spaces set passcode = '' where org_id = $1 and slug = $2", e.orgID, e.slug); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.enroll(t, `{}`, ada); got != http.StatusNotFound {
		t.Fatalf("enroll into an open space = %d, want 404", got)
	}
	if got, _ := e.enroll(t, `{"handle":"`+e.handle(t, "")+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("enroll with an open-space handle = %d, want 404", got)
	}
	if present, _, _ := e.row(t, adaID); present || e.seated(t, adaID) {
		t.Fatal("a weak invite enrolled someone")
	}
}

// A claimed org with the switch off answers exactly as the join door answers
// an outsider; the admin switch turns enrollment on.
func TestClaimedOrgEnrollsOnlyWithTheSwitch(t *testing.T) {
	e := newEnrollEnv(t, false)
	ada, adaID := e.person(t, "Ada")
	joinStatus, joinBody := rawPost(t, e.fed, "/api/orgs/"+e.org+"/spaces/"+e.slug+"/join", `{"passcode":"`+e.code+`"}`, ada)
	gotStatus, gotBody := e.enroll(t, `{"passcode":"`+e.code+`"}`, ada)
	// Same status and message as the join door; only the code tells the page
	// which dead end to draw.
	if gotStatus != joinStatus || errField(t, gotBody, "error") != errField(t, joinBody, "error") ||
		errField(t, joinBody, "code") != "not_org_member" || errField(t, gotBody, "code") != "enroll_refused" {
		t.Fatalf("switch off: enroll %d %q, join %d %q", gotStatus, gotBody, joinStatus, joinBody)
	}
	resp, set := doJSON(t, e.fed, "PATCH", "/api/orgs/"+e.org+"/admin/invites/settings", `{"invitesEnroll":true}`, e.admin)
	if resp.StatusCode != http.StatusOK || set["invitesEnroll"] != true {
		t.Fatalf("turn on = %d %v", resp.StatusCode, set)
	}
	if got, body := e.enroll(t, `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNoContent {
		t.Fatalf("switch on = %d %s", got, body)
	}
	if _, _, via := e.row(t, adaID); via != "invite" {
		t.Fatalf("via = %q", via)
	}
}

// Open mode never enrolls, and a same-slug space in a foreign org is 404.
func TestEnrollRefusesOpenModeAndForeignSlugs(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")
	if got, _ := rawPost(t, e.open, "/api/orgs/"+e.org+"/spaces/"+e.slug+"/enroll", `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNotFound {
		t.Fatalf("open mode enroll = %d, want 404", got)
	}
	if got, body := rawPost(t, e.fed, "/api/orgs/default/spaces/"+e.slug+"/enroll", `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNotFound || !strings.Contains(body, "no such space") {
		t.Fatalf("foreign org slug = %d %s, want 404 no such space", got, body)
	}
	if present, _, _ := e.row(t, adaID); present {
		t.Fatal("enrolled through a refused door")
	}
}

// A link guest is refused at the door, and the SQL lock refuses it even when
// the store is called directly.
func TestEnrollRefusesALinkGuest(t *testing.T) {
	e := newEnrollEnv(t, true)
	_, _, guest := mintAndRedeem(t, e.open, "Guest Room "+randomSlugSuffix(t))
	if got, body := e.enroll(t, `{"passcode":"`+e.code+`"}`, guest); got != http.StatusForbidden || errField(t, body, "code") != "link_guest" {
		t.Fatalf("link guest enroll = %d %s, want 403 link_guest", got, body)
	}
	var guestID string
	if err := e.pool.QueryRow(context.Background(),
		"select id from users where link_id is not null order by created_at desc limit 1").Scan(&guestID); err != nil {
		t.Fatal(err)
	}
	spaces := &store.Spaces{Pool: e.pool}
	target, err := spaces.EnrollTargetBySlugs(context.Background(), e.org, e.slug)
	if err != nil {
		t.Fatal(err)
	}
	out, err := spaces.Enroll(context.Background(), store.EnrollInput{
		Target: target, UserID: guestID, CodeEnrolls: true, OrgEnrolls: true,
		CapLimit: enrollCapLimit, CapWindow: enrollCapWindow,
	})
	if err != nil || out != store.EnrollRefused {
		t.Fatalf("direct store enroll of a link guest = %v (%v), want refused", out, err)
	}
	if present, _, _ := e.row(t, guestID); present {
		t.Fatal("the SQL lock let a link guest into the org")
	}
}

// The org cap refuses with 429 before the handle is spent, and the throttle
// still guards wrong codes.
func TestEnrollCapAndThrottle(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")
	if _, err := e.pool.Exec(context.Background(), `
		insert into passcode_attempts (client_digest, attempts, window_start) values ($1, $2, now())
		on conflict (client_digest) do update set attempts = $2, window_start = now()`,
		store.EnrollCapDigest(e.orgID), enrollCapLimit); err != nil {
		t.Fatal(err)
	}
	h := e.handle(t, e.code)
	if got, _ := e.enroll(t, `{"handle":"`+h+`"}`, ada); got != http.StatusTooManyRequests {
		t.Fatalf("enroll with the cap spent = %d, want 429", got)
	}
	if present, _, _ := e.row(t, adaID); present {
		t.Fatal("enrolled past the cap")
	}
	// The handle survived the 429: freeing the cap lets the same one in.
	if _, err := e.pool.Exec(context.Background(), "delete from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID)); err != nil {
		t.Fatal(err)
	}
	if got, body := e.enroll(t, `{"handle":"`+h+`"}`, ada); got != http.StatusNoContent {
		t.Fatalf("enroll after the cap frees = %d %s", got, body)
	}
	var charged int
	if err := e.pool.QueryRow(context.Background(), "select attempts from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID)).Scan(&charged); err != nil || charged != 1 {
		t.Fatalf("cap charged %d (%v), want 1", charged, err)
	}

	bo, _ := e.person(t, "Bo")
	last := 0
	for range passcodeAttemptLimit + 1 {
		last, _ = e.enroll(t, `{"passcode":"WRONGCOD"}`, bo)
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("wrong-code loop ended %d, want 429", last)
	}
}

// A revoke that lands while an enrollment is in flight wins: the enrollment
// is refused and nothing is seated.
func TestEnrollLosesARaceWithRevoke(t *testing.T) {
	e := newEnrollEnv(t, false)
	if _, err := e.pool.Exec(context.Background(), "update orgs set invites_enroll = true where id = $1", e.orgID); err != nil {
		t.Fatal(err)
	}
	_, adaID := e.person(t, "Ada")
	ctx := context.Background()
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "insert into org_members (org_id, user_id, role, revoked_at) values ($1, $2, 'member', now())", e.orgID, adaID); err != nil {
		t.Fatal(err)
	}
	spaces := &store.Spaces{Pool: e.pool}
	target, err := spaces.EnrollTargetBySlugs(ctx, e.org, e.slug)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan store.EnrollOutcome, 1)
	go func() {
		out, _ := spaces.Enroll(ctx, store.EnrollInput{
			Target: target, UserID: adaID, CodeEnrolls: true, OrgEnrolls: true,
			CapLimit: enrollCapLimit, CapWindow: enrollCapWindow,
		})
		done <- out
	}()
	waitForLockWaiters(t, e.pool, 1)
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-done; got != store.EnrollRefused {
		t.Fatalf("enroll racing a revoke = %v, want refused", got)
	}
	if _, revoked, _ := e.row(t, adaID); !revoked || e.seated(t, adaID) {
		t.Fatalf("revoked %v seated %v", revoked, e.seated(t, adaID))
	}
}

// An owner rotating the code, or opening the space, retires every handle
// minted from the old code, so none of them can still enroll.
func TestRotatedCodeKillsOutstandingHandles(t *testing.T) {
	for _, change := range []string{`{}`, `{"open":true}`} {
		e := newEnrollEnv(t, true)
		h := e.handle(t, e.code)
		if got, _ := requestStatus(e.open, "POST", "/api/orgs/"+e.org+"/spaces/"+e.slug+"/passcode", change, e.admin); got != http.StatusOK {
			t.Fatalf("change %s = %d", change, got)
		}
		ada, adaID := e.person(t, "Ada")
		if got, _ := e.enroll(t, `{"handle":"`+h+`"}`, ada); got == http.StatusNoContent {
			t.Fatalf("change %s: a handle from the old code still enrolled", change)
		}
		if present, _, _ := e.row(t, adaID); present {
			t.Fatalf("change %s: enrolled through a retired handle", change)
		}
	}
}

// A handle is only inserted while the space still holds the checked code.
func TestHandleMintRefusesAStaleCode(t *testing.T) {
	e := newEnrollEnv(t, true)
	spaces := &store.Spaces{Pool: e.pool}
	target, err := spaces.EnrollTargetBySlugs(context.Background(), e.org, e.slug)
	if err != nil {
		t.Fatal(err)
	}
	ok, err := spaces.CreateInviteHandle(context.Background(), target.Space.ID, "STALE234", mustHash(t, "x"+randomSlugSuffix(t)), time.Now().Add(time.Minute), true)
	if err != nil || ok {
		t.Fatalf("mint against a code the space no longer holds = %v (%v), want refused", ok, err)
	}
}

// waitForLockWaiters returns once n backends in this database are waiting on
// a lock, so a test can stage an interleaving without sleeping.
func waitForLockWaiters(t *testing.T, pool *pgxpool.Pool, n int) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var got int
		if err := pool.QueryRow(context.Background(), `
			select count(*) from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock'`).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got >= n {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d backends waiting on a lock, want %d", got, n)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A revoke that holds the person's org_members row while an enrollment holds
// their invite handle must not deadlock: revoke drops the space's handles
// before it locks org_members, and enroll locks the space before the handle.
// A held members row parks the revoke mid-transaction, then the enrollment
// queues behind it.
func TestEnrollAndRevokeDoNotDeadlock(t *testing.T) {
	e := newEnrollEnv(t, true)
	ada, adaID := e.person(t, "Ada")
	if got, _ := e.enroll(t, `{"passcode":"`+e.code+`"}`, ada); got != http.StatusNoContent {
		t.Fatalf("enroll = %d", got)
	}
	h := e.handle(t, e.code)
	spaces := &store.Spaces{Pool: e.pool}
	target, err := spaces.EnrollTargetBySlugs(context.Background(), e.org, e.slug)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	hold, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer hold.Rollback(ctx)
	if _, err := hold.Exec(ctx, "select 1 from members where user_id = $1 for share", adaID); err != nil {
		t.Fatal(err)
	}

	revoked := make(chan int, 1)
	go func() {
		got, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org+"/admin/members/"+adaID, "", e.admin)
		revoked <- got
	}()
	waitForLockWaiters(t, e.pool, 1)
	type result struct {
		out store.EnrollOutcome
		err error
	}
	enrolled := make(chan result, 1)
	go func() {
		out, err := spaces.Enroll(ctx, store.EnrollInput{
			Target: target, UserID: adaID, HandleHash: mustHash(t, h), OrgEnrolls: true,
			CapLimit: enrollCapLimit, CapWindow: enrollCapWindow,
		})
		enrolled <- result{out, err}
	}()
	waitForLockWaiters(t, e.pool, 2)
	if err := hold.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-revoked; got >= 500 {
		t.Fatalf("revoke = %d, want no 5xx", got)
	}
	if r := <-enrolled; r.err != nil || r.out == store.EnrollJoined || r.out == store.EnrollAlreadyMember {
		t.Fatalf("enroll after revoke = %v (%v), want refused without an error", r.out, r.err)
	}
	if _, rev, _ := e.row(t, adaID); !rev || e.seated(t, adaID) {
		t.Fatalf("revoked %v seated %v", rev, e.seated(t, adaID))
	}
}

// Deleting a space while an enrollment into it is in flight must not
// deadlock. Delete locks the space and cascades to its handles and members;
// enroll must therefore hold the space before its handle. A held cap row parks
// the enrollment after its handle lock, then the delete queues behind it.
func TestEnrollAndSpaceDeleteDoNotDeadlock(t *testing.T) {
	e := newEnrollEnv(t, true)
	_, adaID := e.person(t, "Ada")
	h := e.handle(t, e.code)
	spaces := &store.Spaces{Pool: e.pool}
	target, err := spaces.EnrollTargetBySlugs(context.Background(), e.org, e.slug)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	digest := store.EnrollCapDigest(e.orgID)
	if _, err := e.pool.Exec(ctx, `
		insert into passcode_attempts (client_digest, attempts, window_start) values ($1, 0, now())
		on conflict (client_digest) do update set attempts = 0, window_start = now()`, digest); err != nil {
		t.Fatal(err)
	}
	hold, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer hold.Rollback(ctx)
	if _, err := hold.Exec(ctx, "select 1 from passcode_attempts where client_digest = $1 for update", digest); err != nil {
		t.Fatal(err)
	}

	type result struct {
		out store.EnrollOutcome
		err error
	}
	enrolled := make(chan result, 1)
	go func() {
		out, err := spaces.Enroll(ctx, store.EnrollInput{
			Target: target, UserID: adaID, HandleHash: mustHash(t, h), OrgEnrolls: true,
			CapLimit: enrollCapLimit, CapWindow: enrollCapWindow,
		})
		enrolled <- result{out, err}
	}()
	waitForLockWaiters(t, e.pool, 1)
	deleted := make(chan error, 1)
	go func() { deleted <- spaces.Delete(ctx, target.Space.ID) }()
	waitForLockWaiters(t, e.pool, 2)
	if err := hold.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if r := <-enrolled; r.err != nil {
		t.Fatalf("enroll racing a space delete: %v", r.err)
	}
	if err := <-deleted; err != nil {
		t.Fatalf("space delete racing an enroll: %v", err)
	}
}
