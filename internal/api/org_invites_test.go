package api

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lets-parley/parley/internal/store"
)

const orgInviteRefusal = `{"error":"no such org","code":"enroll_refused"}`

// orgInvite makes (or rotates) org B's invite link as its admin.
func (e *enrollEnv) orgInvite(t *testing.T) string {
	t.Helper()
	resp, body := doJSON(t, e.fed, "POST", "/api/orgs/"+e.org+"/admin/invites/link", `{}`, e.admin)
	token, _ := body["token"].(string)
	if resp.StatusCode != http.StatusCreated || len(token) != 43 {
		t.Fatalf("create org invite = %d %v, want 201 with a 256-bit token", resp.StatusCode, body)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	_, saved := doJSON(t, e.fed, "GET", "/api/orgs/"+e.org+"/admin/invites/link", "", e.admin)
	if link, _ := saved["link"].(map[string]any); link["createdAt"] == nil || link["createdAt"] != body["createdAt"] {
		t.Errorf("made at %v, but the saved link says %v", body["createdAt"], saved["link"])
	}
	return token
}

func (e *enrollEnv) redeem(t *testing.T, token string, preview bool, c *http.Cookie) (int, string) {
	t.Helper()
	body := `{"token":"` + token + `"}`
	if preview {
		body = `{"token":"` + token + `","preview":true}`
	}
	status, text := rawPost(t, e.fed, "/api/org-invites/redeem", body, c)
	return status, strings.TrimSpace(text)
}

func (e *enrollEnv) count(t *testing.T, q string, args ...any) int {
	t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func (e *enrollEnv) auditCount(t *testing.T, action, detail string) int {
	t.Helper()
	return e.count(t, "select count(*) from org_audit_log where org_id = $1 and action = $2 and detail = $3", e.orgID, action, detail)
}

func (e *enrollEnv) clearThrottle(t *testing.T) {
	t.Helper()
	if _, err := e.pool.Exec(context.Background(), "delete from passcode_attempts"); err != nil {
		t.Fatal(err)
	}
}

// The whole life of a link: made, opened, used, rotated, revoked. The token
// is in the one answer that made it, and in no other answer, log line or
// audit row.
func TestOrgInviteLifecycle(t *testing.T) {
	logs := newLogCapture()
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(previous) })

	e := newEnrollEnv(t, true)
	link := "/api/orgs/" + e.org + "/admin/invites/link"
	if _, body := doJSON(t, e.fed, "GET", link, "", e.admin); len(body) != 1 || body["link"] != nil {
		t.Fatalf("link before one is made = %v, want null", body)
	}
	first := e.orgInvite(t)
	_, body := doJSON(t, e.fed, "GET", link, "", e.admin)
	got, _ := body["link"].(map[string]any)
	if len(got) != 2 || got["createdBy"] != "B Admin" || got["createdAt"] == nil {
		t.Fatalf("link = %v, want exactly createdAt and createdBy", body)
	}

	ada, adaID := e.person(t, "Ada")
	capRows := func() int {
		return e.count(t, "select count(*) from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID))
	}
	for range 3 {
		status, text := e.redeem(t, first, true, ada)
		if status != http.StatusOK || !strings.Contains(text, `"member":false`) || !strings.Contains(text, `"slug":"`+e.org+`"`) {
			t.Fatalf("preview = %d %s", status, text)
		}
	}
	if present, _, _ := e.row(t, adaID); present || capRows() != 0 || e.auditCount(t, "member.enroll", "via org invite") != 0 {
		t.Fatal("a preview wrote something")
	}
	if status, _ := e.redeem(t, first, true, nil); status != http.StatusUnauthorized {
		t.Fatalf("anonymous preview = %d, want 401", status)
	}

	if status, text := e.redeem(t, first, false, ada); status != http.StatusOK || !strings.Contains(text, `"slug":"`+e.org+`"`) {
		t.Fatalf("redeem = %d %s", status, text)
	}
	if present, revoked, via := e.row(t, adaID); !present || revoked || via != "invite" || e.seated(t, adaID) {
		t.Fatalf("row = %v revoked %v via %q, want an active invite member seated in no space", present, revoked, via)
	}
	// An existing member is told so, and joining again changes nothing.
	if status, text := e.redeem(t, first, true, ada); status != http.StatusOK || !strings.Contains(text, `"member":true`) {
		t.Fatalf("member preview = %d %s", status, text)
	}
	if status, _ := e.redeem(t, first, false, ada); status != http.StatusOK {
		t.Fatalf("member redeem = %d", status)
	}
	if n := e.count(t, "select attempts from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID)); n != 1 {
		t.Fatalf("cap charged %d, want 1", n)
	}
	if n := e.auditCount(t, "member.enroll", "via org invite"); n != 1 {
		t.Fatalf("member.enroll rows = %d, want 1", n)
	}

	second := e.orgInvite(t)
	bo, boID := e.person(t, "Bo")
	if status, text := e.redeem(t, first, false, bo); status != http.StatusNotFound || text != orgInviteRefusal {
		t.Fatalf("rotated link = %d %s", status, text)
	}
	if status, _ := e.redeem(t, second, true, bo); status != http.StatusOK {
		t.Fatalf("new link preview = %d", status)
	}
	for range 2 { // the second has nothing to revoke, and records nothing
		if status, _ := requestStatus(e.fed, "DELETE", link, "", e.admin); status != http.StatusNoContent {
			t.Fatalf("revoke link = %d", status)
		}
	}
	if status, text := e.redeem(t, second, false, bo); status != http.StatusNotFound || text != orgInviteRefusal {
		t.Fatalf("revoked link = %d %s", status, text)
	}
	if present, _, _ := e.row(t, boID); present {
		t.Fatal("a dead link enrolled someone")
	}
	for _, action := range []string{"org.invite.create", "org.invite.rotate", "org.invite.revoke"} {
		if n := e.auditCount(t, action, ""); n != 1 {
			t.Errorf("%s rows = %d, want 1", action, n)
		}
	}
	if !strings.Contains(logs.String(), "event=org.member.enroll") {
		t.Fatal("no org.member.enroll security event was captured")
	}
	for _, token := range []string{first, second} {
		if strings.Contains(logs.String(), token) {
			t.Error("a token reached the log")
		}
		if n := e.count(t, "select count(*) from org_audit_log a where strpos(a::text, $1) > 0", token); n != 0 {
			t.Error("a token reached the audit log")
		}
	}
}

// Every way a link can fail answers the same bytes, names nothing, enrolls
// nobody, and keeps the guess it was charged: a refund would tell a live
// token apart from an unknown one at the ninth try.
func TestOrgInviteRefusalsAreIdentical(t *testing.T) {
	e := newEnrollEnv(t, true)
	revoked, revokedID := e.person(t, "Rae")
	if status, _ := e.redeem(t, e.orgInvite(t), false, revoked); status != http.StatusOK {
		t.Fatalf("enroll Rae = %d", status)
	}
	if status, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org+"/admin/members/"+revokedID, "", e.admin); status != http.StatusNoContent {
		t.Fatalf("revoke Rae = %d", status)
	}
	rotated := e.orgInvite(t)
	live := e.orgInvite(t)
	unknown, _ := store.NewToken()
	ada, adaID := e.person(t, "Ada")
	exec := func(q string) func() {
		return func() {
			if _, err := e.pool.Exec(context.Background(), q, e.orgID); err != nil {
				t.Fatal(err)
			}
		}
	}
	none := func() {}
	cases := []struct {
		name, token string
		who         *http.Cookie
		before      func()
		after       func()
		open        bool
	}{
		{"unknown", unknown, ada, none, none, false},
		{"malformed", "not a token!", ada, none, none, false},
		{"empty", "", ada, none, none, false},
		{"rotated", rotated, ada, none, none, false},
		{"revoked member", live, revoked, none, none, false},
		{"open mode", live, ada, none, none, true},
		{"claimed org, switch off", live, ada,
			exec("update orgs set claim_value = 'b-group' where id = $1"), exec("update orgs set claim_value = null where id = $1"), false},
	}
	for _, c := range cases {
		c.before()
		for _, flag := range []string{"true", "false"} {
			e.clearThrottle(t)
			srv := e.fed
			if c.open {
				srv = e.open
			}
			status, text := rawPost(t, srv, "/api/org-invites/redeem", `{"token":"`+c.token+`","preview":`+flag+`}`, c.who)
			if status != http.StatusNotFound || strings.TrimSpace(text) != orgInviteRefusal {
				t.Errorf("%s, preview %s = %d %q, want 404 %s", c.name, flag, status, text, orgInviteRefusal)
			}
			if n := e.count(t, "select coalesce(sum(attempts), 0) from passcode_attempts"); n != 1 {
				t.Errorf("%s, preview %s left %d guesses charged, want 1", c.name, flag, n)
			}
		}
		c.after()
	}
	if present, _, _ := e.row(t, adaID); present {
		t.Fatal("a refused link enrolled someone")
	}
	if _, still, _ := e.row(t, revokedID); !still {
		t.Fatal("a link cleared a revocation")
	}
	// The link itself is good, so each refusal above was for its own reason.
	if status, _ := e.redeem(t, live, false, ada); status != http.StatusOK {
		t.Fatalf("live link = %d", status)
	}

	e.clearThrottle(t)
	last := 0
	for range passcodeAttemptLimit + 1 {
		last, _ = e.redeem(t, unknown, true, ada)
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("guessing loop ended %d, want 429", last)
	}
}

// A claimed org has no link to give until its admin lets invites in, and
// turning the switch back off stops a link that was already sent.
func TestOrgInviteFollowsTheSwitch(t *testing.T) {
	e := newEnrollEnv(t, false)
	link := "/api/orgs/" + e.org + "/admin/invites/link"
	set := func(on string) {
		t.Helper()
		if status, _ := requestStatus(e.fed, "PATCH", "/api/orgs/"+e.org+"/admin/invites/settings", `{"invitesEnroll":`+on+`}`, e.admin); status != http.StatusOK {
			t.Fatalf("switch %s = %d", on, status)
		}
	}
	if resp, body := doJSON(t, e.fed, "POST", link, `{}`, e.admin); resp.StatusCode != http.StatusConflict || body["code"] != "invites_off" {
		t.Fatalf("create with the switch off = %d %v, want 409 invites_off", resp.StatusCode, body)
	}
	set("true")
	if resp, body := doJSON(t, e.open, "POST", link, `{}`, e.admin); resp.StatusCode != http.StatusConflict || body["code"] != "invites_off" {
		t.Fatalf("create in open mode = %d %v, want 409 invites_off", resp.StatusCode, body)
	}
	token := e.orgInvite(t)
	ada, _ := e.person(t, "Ada")
	set("false")
	if status, _ := e.redeem(t, token, false, ada); status != http.StatusNotFound {
		t.Fatalf("switch off = %d, want 404", status)
	}
	set("true")
	if status, _ := e.redeem(t, token, false, ada); status != http.StatusOK {
		t.Fatalf("switch on = %d, want 200", status)
	}
}

// A space invite and an org invite spend one hourly budget, and a 429 charges
// nothing.
func TestOrgInviteSharesTheEnrollCap(t *testing.T) {
	e := newEnrollEnv(t, true)
	token := e.orgInvite(t)
	if _, err := e.pool.Exec(context.Background(),
		"insert into passcode_attempts (client_digest, attempts, window_start) values ($1, $2, now())",
		store.EnrollCapDigest(e.orgID), enrollCapLimit-1); err != nil {
		t.Fatal(err)
	}
	ada, _ := e.person(t, "Ada")
	if status, _ := e.enroll(t, `{"passcode":"`+e.code+`"}`, ada); status != http.StatusNoContent {
		t.Fatalf("space enroll = %d", status)
	}
	bo, boID := e.person(t, "Bo")
	if status, text := e.redeem(t, token, false, bo); status != http.StatusTooManyRequests || errField(t, text, "code") != "enroll_capped" {
		t.Fatalf("org invite past the shared cap = %d %s, want 429 enroll_capped", status, text)
	}
	if present, _, _ := e.row(t, boID); present {
		t.Fatal("enrolled past the cap")
	}
	if n := e.count(t, "select attempts from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID)); n != enrollCapLimit {
		t.Fatalf("cap = %d after a 429, want %d", n, enrollCapLimit)
	}
}

// Another org's admin gets the 404 of an org that does not exist, an ordinary
// member 403, and neither touches the link.
func TestOrgInviteIsTheOrgAdminsAlone(t *testing.T) {
	e := newEnrollEnv(t, true)
	token := e.orgInvite(t)
	foreign, foreignID := e.person(t, "C Admin")
	otherOrgAdmin(t, e.pool, foreignID, false)
	member, memberID := e.person(t, "Mel")
	if status, _ := e.redeem(t, token, false, member); status != http.StatusOK {
		t.Fatalf("enroll Mel = %d", status)
	}
	for _, method := range []string{"GET", "POST", "DELETE"} {
		if status, _ := requestStatus(e.fed, method, "/api/orgs/"+e.org+"/admin/invites/link", "", foreign); status != http.StatusNotFound {
			t.Errorf("%s as another org's admin = %d, want 404", method, status)
		}
		if status, _ := requestStatus(e.fed, method, "/api/orgs/"+e.org+"/admin/invites/link", "", member); status != http.StatusForbidden {
			t.Errorf("%s as a member = %d, want 403", method, status)
		}
	}
	if status, _ := e.redeem(t, token, true, member); status != http.StatusOK {
		t.Fatalf("the link no longer works after refused writes: %d (member %s)", status, memberID)
	}
}

// Revoking a member deletes the link they may hold, so a second account cannot
// use it; a revoke that is refused leaves the link alone.
func TestRevokingAMemberDeletesTheOrgInvite(t *testing.T) {
	e := newEnrollEnv(t, true)
	token := e.orgInvite(t)
	ada, adaID := e.person(t, "Ada")
	if status, _ := e.redeem(t, token, false, ada); status != http.StatusOK {
		t.Fatalf("enroll = %d", status)
	}
	members := "/api/orgs/" + e.org + "/admin/members/"
	if status, _ := requestStatus(e.fed, "DELETE", members+e.adminID, "", e.admin); status != http.StatusConflict {
		t.Fatalf("revoke the last admin = %d, want 409", status)
	}
	alt, altID := e.person(t, "Ada Again")
	if status, _ := e.redeem(t, token, true, alt); status != http.StatusOK {
		t.Fatalf("a refused revoke killed the link: %d", status)
	}
	if status, _ := requestStatus(e.fed, "DELETE", members+adaID, "", e.admin); status != http.StatusNoContent {
		t.Fatalf("revoke = %d", status)
	}
	if status, _ := e.redeem(t, token, false, alt); status != http.StatusNotFound {
		t.Fatalf("second account with the old link = %d, want 404", status)
	}
	if present, _, _ := e.row(t, altID); present {
		t.Fatal("second account was enrolled")
	}
	if n := e.auditCount(t, "org.invite.revoke", "member revoked"); n != 1 {
		t.Fatalf("org.invite.revoke rows = %d, want 1", n)
	}
}

// A link guest is refused at the door, and the SQL lock refuses it even when
// the store is called directly.
func TestOrgInviteRefusesALinkGuest(t *testing.T) {
	e := newEnrollEnv(t, true)
	token := e.orgInvite(t)
	_, _, guest := mintAndRedeem(t, e.open, "Guest Room "+randomSlugSuffix(t))
	if status, text := e.redeem(t, token, false, guest); status != http.StatusForbidden {
		t.Fatalf("link guest = %d %s, want 403", status, text)
	}
	var guestID string
	if err := e.pool.QueryRow(context.Background(), "select id from users where link_id is not null").Scan(&guestID); err != nil {
		t.Fatal(err)
	}
	_, out, err := (&store.Orgs{Pool: e.pool}).RedeemInvite(context.Background(), mustHash(t, token), guestID, enrollCapLimit, enrollCapWindow)
	if err != nil || out != store.EnrollRefused {
		t.Fatalf("direct redeem by a link guest = %v (%v), want refused", out, err)
	}
	if present, _, _ := e.row(t, guestID); present {
		t.Fatal("the SQL lock let a link guest into the org")
	}
}

type redeemResult struct {
	out store.EnrollOutcome
	err error
}

func (e *enrollEnv) redeemAsync(t *testing.T, token, userID string) chan redeemResult {
	t.Helper()
	hash := mustHash(t, token)
	done := make(chan redeemResult, 1)
	go func() {
		_, out, err := (&store.Orgs{Pool: e.pool}).RedeemInvite(context.Background(), hash, userID, enrollCapLimit, enrollCapWindow)
		done <- redeemResult{out, err}
	}()
	return done
}

// parkOnCap holds the org's cap row, so a redeem stops after it has locked the
// org and the invite. The returned func lets it go on.
func (e *enrollEnv) parkOnCap(t *testing.T) (release func()) {
	t.Helper()
	ctx := context.Background()
	digest := store.EnrollCapDigest(e.orgID)
	if _, err := e.pool.Exec(ctx, "insert into passcode_attempts (client_digest, attempts, window_start) values ($1, 0, now())", digest); err != nil {
		t.Fatal(err)
	}
	return e.hold(t, "select 1 from passcode_attempts where client_digest = $1 for update", digest)
}

func (e *enrollEnv) hold(t *testing.T, q string, args ...any) (release func()) {
	t.Helper()
	ctx := context.Background()
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback(ctx) })
	if _, err := tx.Exec(ctx, q, args...); err != nil {
		t.Fatal(err)
	}
	return func() {
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
}

// A rotate or revoke that starts while a redeem is in flight waits for it, so
// it never returns while the dead link can still enroll somebody.
func TestRotateAndRevokeWaitForARedeemInFlight(t *testing.T) {
	for _, method := range []string{"POST", "DELETE"} {
		e := newEnrollEnv(t, true)
		token := e.orgInvite(t)
		_, adaID := e.person(t, "Ada")
		release := e.parkOnCap(t)
		redeemed := e.redeemAsync(t, token, adaID)
		waitForLockWaiters(t, e.pool, 1)
		wrote := make(chan int, 1)
		go func() {
			status, _ := requestStatus(e.fed, method, "/api/orgs/"+e.org+"/admin/invites/link", "", e.admin)
			wrote <- status
		}()
		waitForLockWaiters(t, e.pool, 2)
		release()
		if r := <-redeemed; r.err != nil || r.out != store.EnrollJoined {
			t.Fatalf("%s: redeem that came first = %v (%v), want joined", method, r.out, r.err)
		}
		if status := <-wrote; status >= 300 {
			t.Fatalf("%s behind a redeem = %d", method, status)
		}
	}
}

// The other order: a redeem that read a live token, then finds the row rotated
// or gone once it gets the lock, enrolls nobody.
func TestRedeemLosesToARotateOrRevoke(t *testing.T) {
	for _, write := range []string{
		"update org_invites set token_hash = '\\x00' where org_id = $1",
		"delete from org_invites where org_id = $1",
	} {
		e := newEnrollEnv(t, true)
		token := e.orgInvite(t)
		_, adaID := e.person(t, "Ada")
		commit := e.hold(t, write, e.orgID)
		redeemed := e.redeemAsync(t, token, adaID)
		waitForLockWaiters(t, e.pool, 1)
		commit()
		if r := <-redeemed; r.err != nil || r.out != store.EnrollBadHandle {
			t.Fatalf("%s: redeem = %v (%v), want refused", write, r.out, r.err)
		}
		if present, _, _ := e.row(t, adaID); present {
			t.Fatalf("%s: a dead link enrolled someone", write)
		}
	}
}

// Revoking a member while their second account redeems: the revoke has already
// deleted the link, so the redeem waits and then finds nothing.
func TestRedeemLosesToAMemberRevoke(t *testing.T) {
	e := newEnrollEnv(t, true)
	token := e.orgInvite(t)
	ada, adaID := e.person(t, "Ada")
	if status, _ := e.redeem(t, token, false, ada); status != http.StatusOK {
		t.Fatalf("enroll = %d", status)
	}
	_, altID := e.person(t, "Ada Again")
	release := e.hold(t, "select 1 from org_members where org_id = $1 and user_id = $2 for update", e.orgID, adaID)
	revoked := make(chan int, 1)
	go func() {
		status, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org+"/admin/members/"+adaID, "", e.admin)
		revoked <- status
	}()
	waitForLockWaiters(t, e.pool, 1)
	redeemed := e.redeemAsync(t, token, altID)
	waitForLockWaiters(t, e.pool, 2)
	release()
	if status := <-revoked; status != http.StatusNoContent {
		t.Fatalf("revoke = %d", status)
	}
	if r := <-redeemed; r.err != nil || r.out != store.EnrollBadHandle {
		t.Fatalf("second account = %v (%v), want refused", r.out, r.err)
	}
}

// Making a link and revoking its maker take turns: whichever starts first, the
// org has no link once both are done.
func TestCreateInviteAndMemberRevokeTakeTurns(t *testing.T) {
	for _, tc := range []struct {
		name                 string
		existing, mintsFirst bool
	}{
		{"revoke first, over a live link", true, false},
		{"revoke first, no link yet", false, false},
		{"mint first, over a live link", true, true},
		{"mint first, no link yet", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnrollEnv(t, true)
			first := e.orgInvite(t)
			x, xID := e.person(t, "Xavier")
			if status, _ := e.redeem(t, first, false, x); status != http.StatusOK {
				t.Fatalf("enroll = %d", status)
			}
			if _, err := e.pool.Exec(context.Background(), "update org_members set role = 'admin' where org_id = $1 and user_id = $2", e.orgID, xID); err != nil {
				t.Fatal(err)
			}
			link := "/api/orgs/" + e.org + "/admin/invites/link"
			if !tc.existing {
				requestStatus(e.fed, "DELETE", link, "", e.admin)
			}
			revoked, made := make(chan int, 1), make(chan int, 1)
			revoke := func() {
				status, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org+"/admin/members/"+xID, "", e.admin)
				revoked <- status
			}
			mint := func() {
				status, _ := requestStatus(e.fed, "POST", link, "{}", x)
				made <- status
			}
			// Their membership row, held here, stops the first write part way.
			release := e.hold(t, "select 1 from org_members where org_id = $1 and user_id = $2 for update", e.orgID, xID)
			writes := []func(){revoke, mint}
			want := http.StatusNotFound
			if tc.mintsFirst {
				writes = []func(){mint, revoke}
				want = http.StatusCreated
			}
			for i, write := range writes {
				go write()
				waitForLockWaiters(t, e.pool, i+1)
			}
			release()
			if status := <-revoked; status != http.StatusNoContent {
				t.Errorf("revoke = %d, want 204", status)
			}
			if status := <-made; status != want {
				t.Errorf("create = %d, want %d", status, want)
			}
			if n := e.count(t, "select count(*) from org_invites where org_id = $1", e.orgID); n != 0 {
				t.Errorf("%d links once both are done, want none", n)
			}
		})
	}
}

// CreateInvite reads the acting admin's role under lock, in the same
// transaction as the write.
func TestCreateInviteReadsTheRoleUnderLock(t *testing.T) {
	e := newEnrollEnv(t, true)
	x, xID := e.person(t, "Xavier")
	if _, err := e.pool.Exec(context.Background(), "insert into org_members (org_id, user_id, role) values ($1, $2, 'admin')", e.orgID, xID); err != nil {
		t.Fatal(err)
	}
	commit := e.hold(t, "update org_members set role = 'member' where org_id = $1 and user_id = $2", e.orgID, xID)
	made := make(chan int, 1)
	go func() {
		status, _ := requestStatus(e.fed, "POST", "/api/orgs/"+e.org+"/admin/invites/link", "{}", x)
		made <- status
	}()
	waitForLockWaiters(t, e.pool, 1)
	commit()
	if status := <-made; status != http.StatusForbidden {
		t.Errorf("create = %d, want 403", status)
	}
	if n := e.count(t, "select count(*) from org_invites where org_id = $1", e.orgID); n != 0 {
		t.Errorf("%d links, want none", n)
	}
}

// Creates and redeems queue on the org row with a member revoke, so a steady
// stream of either does not hold the revoke up.
func TestMemberRevokeGetsItsTurn(t *testing.T) {
	for _, name := range []string{"creates", "redeems"} {
		t.Run(name, func(t *testing.T) {
			e := newEnrollEnv(t, true)
			hash := mustHash(t, e.orgInvite(t))
			_, xID := e.person(t, "Xavier")
			if _, err := e.pool.Exec(context.Background(), "insert into org_members (org_id, user_id, role) values ($1, $2, 'member')", e.orgID, xID); err != nil {
				t.Fatal(err)
			}
			work := func() {
				_, _, _ = (&store.Orgs{Pool: e.pool}).RedeemInvite(context.Background(), hash, xID, enrollCapLimit, enrollCapWindow)
			}
			if name == "creates" {
				work = func() { requestStatus(e.fed, "POST", "/api/orgs/"+e.org+"/admin/invites/link", "{}", e.admin) }
			}
			var stop atomic.Bool
			var ran atomic.Int64
			var wg sync.WaitGroup
			for range 8 {
				wg.Go(func() {
					for !stop.Load() {
						work()
						ran.Add(1)
					}
				})
			}
			defer wg.Wait()
			defer stop.Store(true)
			for ran.Load() < 40 {
				time.Sleep(time.Millisecond)
			}
			revoked := make(chan int, 1)
			go func() {
				status, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org+"/admin/members/"+xID, "", e.admin)
				revoked <- status
			}()
			select {
			case status := <-revoked:
				if status != http.StatusNoContent {
					t.Fatalf("revoke = %d, want 204", status)
				}
			case <-time.After(5 * time.Second):
				t.Error("the revoke was still waiting after 5s")
				stop.Store(true)
				<-revoked
			}
		})
	}
}

// Someone enrolled by another invite since the first read is already a member,
// not refused, and the hourly cap is not charged for them.
func TestEnrollLosingToAnotherEnrollIsAlreadyAMember(t *testing.T) {
	for _, via := range []string{"space", "org"} {
		t.Run(via, func(t *testing.T) {
			ctx := context.Background()
			e := newEnrollEnv(t, true)
			token := e.orgInvite(t)
			_, adaID := e.person(t, "Ada")
			commit := e.hold(t, "insert into org_members (org_id, user_id, role) values ($1, $2, 'member')", e.orgID, adaID)
			var done chan redeemResult
			if via == "org" {
				done = e.redeemAsync(t, token, adaID)
			} else {
				spaces := &store.Spaces{Pool: e.pool}
				target, err := spaces.EnrollTargetBySlugs(ctx, e.org, e.slug)
				if err != nil {
					t.Fatal(err)
				}
				done = make(chan redeemResult, 1)
				go func() {
					out, err := spaces.Enroll(ctx, store.EnrollInput{
						Target: target, UserID: adaID, CodeEnrolls: true, OrgEnrolls: true,
						CapLimit: enrollCapLimit, CapWindow: enrollCapWindow,
					})
					done <- redeemResult{out, err}
				}()
			}
			waitForLockWaiters(t, e.pool, 1)
			commit()
			if r := <-done; r.err != nil || r.out != store.EnrollAlreadyMember {
				t.Fatalf("enroll = %v (%v), want already a member", r.out, r.err)
			}
			if got, want := e.seated(t, adaID), via == "space"; got != want {
				t.Errorf("seated = %v, want %v", got, want)
			}
			if n := e.count(t, "select coalesce(sum(attempts), 0) from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID)); n != 0 {
				t.Errorf("cap charged %d, want 0", n)
			}
		})
	}
}

// A revoked row that appears after the first read is a refusal, not an existing
// membership, and the hourly cap is not charged for it.
func TestEnrollRefusesARevokedRowThatAppears(t *testing.T) {
	e := newEnrollEnv(t, false)
	if _, err := e.pool.Exec(context.Background(), "update orgs set invites_enroll = true where id = $1", e.orgID); err != nil {
		t.Fatal(err)
	}
	token := e.orgInvite(t)
	_, adaID := e.person(t, "Ada")
	commit := e.hold(t, "insert into org_members (org_id, user_id, role, revoked_at) values ($1, $2, 'member', now())", e.orgID, adaID)
	done := e.redeemAsync(t, token, adaID)
	waitForLockWaiters(t, e.pool, 1)
	commit()
	if r := <-done; r.err != nil || r.out != store.EnrollRefused {
		t.Fatalf("redeem = %v (%v), want refused", r.out, r.err)
	}
	if present, revoked, _ := e.row(t, adaID); !present || !revoked {
		t.Errorf("present = %v, revoked = %v, want the revoked row untouched", present, revoked)
	}
	if n := e.count(t, "select coalesce(sum(attempts), 0) from passcode_attempts where client_digest = $1", store.EnrollCapDigest(e.orgID)); n != 0 {
		t.Errorf("cap charged %d, want 0", n)
	}
}

// One person redeeming twice at once is a member both times, never refused.
func TestDoubleRedeemIsNotRefused(t *testing.T) {
	e := newEnrollEnv(t, true)
	token := e.orgInvite(t)
	_, adaID := e.person(t, "Ada")
	release := e.parkOnCap(t)
	first := e.redeemAsync(t, token, adaID)
	waitForLockWaiters(t, e.pool, 1)
	second := e.redeemAsync(t, token, adaID)
	waitForLockWaiters(t, e.pool, 2)
	release()
	if r := <-first; r.err != nil || r.out != store.EnrollJoined {
		t.Fatalf("first = %v (%v), want joined", r.out, r.err)
	}
	if r := <-second; r.err != nil || r.out != store.EnrollAlreadyMember {
		t.Fatalf("second = %v (%v), want already a member", r.out, r.err)
	}
}

// A purge locks the org and cascades to its invite. A redeem must hold the org
// before the invite, or the two deadlock.
func TestRedeemAndPurgeDoNotDeadlock(t *testing.T) {
	e := newEnrollEnv(t, true)
	token := e.orgInvite(t)
	_, adaID := e.person(t, "Ada")
	// Held here, a redeem stops between its org lock and its invite lock.
	release := e.hold(t, "select 1 from org_invites where org_id = $1 for update", e.orgID)
	redeemed := e.redeemAsync(t, token, adaID)
	waitForLockWaiters(t, e.pool, 1)
	purged := make(chan int, 1)
	go func() {
		status, _ := requestStatus(e.fed, "DELETE", "/api/orgs/"+e.org, `{"confirm":"`+e.org+`"}`, e.admin)
		purged <- status
	}()
	waitForLockWaiters(t, e.pool, 2)
	release()
	if r := <-redeemed; r.err != nil {
		t.Fatalf("redeem racing a purge: %v", r.err)
	}
	if status := <-purged; status != http.StatusOK {
		t.Fatalf("purge racing a redeem = %d", status)
	}
	if n := e.count(t, "select count(*) from org_invites"); n != 0 {
		t.Fatalf("invites after the purge = %d, want 0", n)
	}
}
