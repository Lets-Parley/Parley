package api

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestPasscodeNormalizeAndMatch(t *testing.T) {
	if !passcodeMatches("K7M2QX", "k7m2 qx") {
		t.Fatal("a pasted code with a space should still match")
	}
	if !passcodeMatches("K7M2QX", "K7M2-QX") {
		t.Fatal("a hyphenated code should still match")
	}
	if passcodeMatches("K7M2QX", "K7M2QY") {
		t.Fatal("a wrong code matched")
	}
	if passcodeMatches("K7M2QX", "") {
		t.Fatal("an empty code matched a protected space")
	}
}

func TestNewPasscodeShape(t *testing.T) {
	seen := map[string]bool{}
	for range 200 {
		code := newPasscode()
		if len(code) != passcodeLength {
			t.Fatalf("length %d: %q", len(code), code)
		}
		for _, r := range code {
			if !strings.ContainsRune(passcodeAlphabet, r) {
				t.Fatalf("character %q outside the alphabet: %q", r, code)
			}
		}
		seen[code] = true
	}
	// Not a randomness test — just a guard against a constant generator.
	if len(seen) < 190 {
		t.Fatalf("only %d distinct codes out of 200", len(seen))
	}
}

// backdateAttempts moves a client's window_start into the past, which is how a
// test ages a window now that the limiter reads its clock from Postgres rather
// than from the process. It is the same thing the passage of time would do.
func backdateAttempts(t *testing.T, l *attemptLimiter, key string, by time.Duration) {
	t.Helper()
	tag, err := l.pool.Exec(context.Background(), `
		update passcode_attempts
		set window_start = window_start - make_interval(secs => $2)
		where client_digest = $1`, attemptDigest(key), by.Seconds())
	if err != nil {
		t.Fatal(err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("back-dating %q touched %d rows, want 1", key, tag.RowsAffected())
	}
}

func TestAttemptLimiterWindow(t *testing.T) {
	ctx := context.Background()
	l := newAttemptLimiter(testPool(t))

	for i := range passcodeAttemptLimit {
		if !l.take(ctx, "addr|space") {
			t.Fatalf("attempt %d should be allowed", i+1)
		}
	}
	if l.take(ctx, "addr|space") {
		t.Fatal("the attempt past the limit should be refused")
	}
	if !l.blockedFor(ctx, "addr|space") {
		t.Fatal("a spent budget should read as blocked")
	}
	// A different caller is unaffected by someone else's guessing.
	if !l.take(ctx, "other|space") {
		t.Fatal("a different key should have its own budget")
	}
	if l.blockedFor(ctx, "other|space") {
		t.Fatal("one caller's guessing blocked another")
	}

	// The window slides: age both callers past it and the spent budget refills.
	// Past the sweep age, the longest window any limiter sharing the table uses.
	aged := attemptSweepAge + time.Second
	backdateAttempts(t, l, "addr|space", aged)
	backdateAttempts(t, l, "other|space", aged)
	if !l.take(ctx, "addr|space") {
		t.Fatal("the budget should refill after the window")
	}
	if l.blockedFor(ctx, "addr|space") {
		t.Fatal("attempts from before the window still counted")
	}
	// An expired window starts over rather than resuming: the refilled budget
	// is the whole budget, not one guess borrowed from the old one.
	for i := 1; i < passcodeAttemptLimit; i++ {
		if !l.take(ctx, "addr|space") {
			t.Fatalf("attempt %d of the refilled window should be allowed", i+1)
		}
	}
	if l.take(ctx, "addr|space") {
		t.Fatal("the refilled window handed out more than the limit")
	}

	// Expired rows are swept rather than kept forever: only the key that came
	// back inside the window survives. take sweeps only now and then, so the
	// test runs the sweep itself.
	l.sweep(ctx)
	var rows int
	if err := l.pool.QueryRow(ctx, "select count(*) from passcode_attempts").Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("expired rows were not swept: %d rows remain", rows)
	}
}

func TestSpacePasscodeGate(t *testing.T) {
	srv := testServer(t)
	owner := signup(t, srv, "Owner")

	_, created := doJSON(t, srv, "POST", "/api/spaces", `{"name":"Locked Room"}`, owner)
	code, _ := created["passcode"].(string)
	if code == "" || created["protected"] != true {
		t.Fatalf("a new space should be protected by default: %v", created)
	}

	// A stranger learns the name and that a code is needed — nothing else.
	stranger := signup(t, srv, "Stranger")
	_, view := doJSON(t, srv, "GET", "/api/orgs/default/spaces/locked-room", "", stranger)
	if view["protected"] != true || view["members"] != nil || view["passcode"] != nil {
		t.Fatalf("stranger view leaked something: %v", view)
	}

	// Wrong code is refused with copy that names the problem.
	resp, body := doJSON(t, srv, "POST", "/api/orgs/default/spaces/locked-room/join", `{"passcode":"AAAAAA"}`, stranger)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("wrong passcode: %d", resp.StatusCode)
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "6 characters") {
		t.Fatalf("unhelpful error: %v", body["error"])
	}

	// Right code gets in, and the roster then carries the code for sharing.
	if resp, _ := doJSON(t, srv, "POST", "/api/orgs/default/spaces/locked-room/join",
		`{"passcode":"`+strings.ToLower(code)+`"}`, stranger); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("correct passcode rejected: %d", resp.StatusCode)
	}
	_, member := doJSON(t, srv, "GET", "/api/orgs/default/spaces/locked-room", "", stranger)
	if member["passcode"] != code {
		t.Fatalf("members should be able to read the code: %v", member["passcode"])
	}

	// Re-joining as a member never re-presents the code.
	if resp, _ := doJSON(t, srv, "POST", "/api/orgs/default/spaces/locked-room/join", "", stranger); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("member rejoin: %d", resp.StatusCode)
	}

	// Rotating invalidates the old code.
	_, rotated := doJSON(t, srv, "POST", "/api/orgs/default/spaces/locked-room/passcode", "", owner)
	next, _ := rotated["passcode"].(string)
	if next == "" || next == code {
		t.Fatalf("rotate should mint a new code: %v", rotated)
	}
	outsider := signup(t, srv, "Late")
	if resp, _ := doJSON(t, srv, "POST", "/api/orgs/default/spaces/locked-room/join",
		`{"passcode":"`+code+`"}`, outsider); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("the retired code still worked: %d", resp.StatusCode)
	}

	// Opening the space drops the door entirely.
	if resp, opened := doJSON(t, srv, "POST", "/api/orgs/default/spaces/locked-room/passcode", `{"open":true}`, owner); opened["protected"] != false {
		t.Fatalf("open: %d %v", resp.StatusCode, opened)
	}
	if resp, _ := doJSON(t, srv, "POST", "/api/orgs/default/spaces/locked-room/join", "", outsider); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("open space should admit anyone: %d", resp.StatusCode)
	}
}

func TestSpacePasscodeThrottled(t *testing.T) {
	srv := testServer(t)
	owner := signup(t, srv, "Owner")
	doJSON(t, srv, "POST", "/api/spaces", `{"name":"Throttle Room"}`, owner)

	guesser := signup(t, srv, "Guesser")
	var last int
	for range passcodeAttemptLimit + 2 {
		resp, _ := doJSON(t, srv, "POST", "/api/orgs/default/spaces/throttle-room/join", `{"passcode":"ZZZZZZ"}`, guesser)
		last = resp.StatusCode
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("guessing was never throttled: last status %d", last)
	}
}

func TestOpenSpaceOnRequest(t *testing.T) {
	srv := testServer(t)
	owner := signup(t, srv, "Owner")
	_, created := doJSON(t, srv, "POST", "/api/spaces", `{"name":"Open Room","open":true}`, owner)
	if created["protected"] != false || created["passcode"] != "" {
		t.Fatalf("explicitly open space: %v", created)
	}
	stranger := signup(t, srv, "Stranger")
	if resp, _ := doJSON(t, srv, "POST", "/api/orgs/default/spaces/open-room/join", "", stranger); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("open space join: %d", resp.StatusCode)
	}
}

// Folding a random byte with modulo would make the first six letters of the
// alphabet noticeably more likely; the generator uses rejection sampling, so
// the distribution across positions stays flat.
func TestNewPasscodeIsUnbiased(t *testing.T) {
	const draws = 60000
	counts := map[rune]int{}
	for range draws {
		for _, r := range newPasscode() {
			counts[r]++
		}
	}
	if len(counts) != len(passcodeAlphabet) {
		t.Fatalf("only %d of %d characters ever appeared", len(counts), len(passcodeAlphabet))
	}
	expected := float64(draws*passcodeLength) / float64(len(passcodeAlphabet))
	for r, n := range counts {
		// A modulo fold would push the first six characters ~20% over; 8% is
		// far outside sampling noise at this size but well under that bias.
		if delta := (float64(n) - expected) / expected; delta > 0.08 || delta < -0.08 {
			t.Fatalf("character %q appeared %d times, expected ~%.0f (%.1f%% off)", r, n, expected, delta*100)
		}
	}
}

// A chunked request declares Content-Length -1. The join door has to read the
// passcode out of it anyway, or a correct code is silently refused.
func TestPasscodeAcceptedFromChunkedBody(t *testing.T) {
	srv := testServer(t)
	owner := signup(t, srv, "Owner")
	_, created := doJSON(t, srv, "POST", "/api/spaces", `{"name":"Chunked Room"}`, owner)
	code := created["passcode"].(string)

	stranger := signup(t, srv, "Stranger")
	// http.NewRequest with a plain io.Reader (not *strings.Reader) leaves
	// ContentLength unset, so net/http streams the body chunked.
	body := io.MultiReader(strings.NewReader(`{"passcode":"` + code + `"}`))
	req, _ := http.NewRequest("POST", srv.URL+"/api/orgs/default/spaces/chunked-room/join", body)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", testOrigin)
	req.AddCookie(stranger)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("chunked join refused: %d", resp.StatusCode)
	}
}

// A door window aged past its minute but not past the sweep age refills
// through the upsert's reset branch, not through the sweep.
func TestAttemptLimiterRefillWithoutSweep(t *testing.T) {
	ctx := context.Background()
	l := newAttemptLimiter(testPool(t))
	for range passcodeAttemptLimit {
		l.take(ctx, "addr|space")
	}
	if l.take(ctx, "addr|space") {
		t.Fatal("the attempt past the limit should be refused")
	}
	backdateAttempts(t, l, "addr|space", passcodeAttemptWindow+time.Second)
	if !l.take(ctx, "addr|space") {
		t.Fatal("a window past its minute should refill")
	}
	// The refill starts a fresh window: the rest of its budget, then a refusal.
	for range passcodeAttemptLimit - 1 {
		l.take(ctx, "addr|space")
	}
	if l.take(ctx, "addr|space") {
		t.Fatal("a refilled window should run out like any other")
	}
}

// TestJoinCodeChangesAreOwnerOnlyAndAudited pins #1343: a member reads the
// code but cannot rotate, open or protect the space, and every change an
// owner makes lands one org_audit_log row naming the owner and the space.
func TestJoinCodeChangesAreOwnerOnlyAndAudited(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{})
	ctx := context.Background()
	owner, ownerID := signupWithID(t, srv, "Owner")
	_, created := doJSON(t, srv, "POST", "/api/spaces", `{"name":"Audit Room"}`, owner)
	code, _ := created["passcode"].(string)
	member := signup(t, srv, "Member")
	if resp, _ := doJSON(t, srv, "POST", "/api/orgs/default/spaces/audit-room/join", `{"passcode":"`+code+`"}`, member); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("member join: %d", resp.StatusCode)
	}
	var spaceID string
	if err := pool.QueryRow(ctx, "select id from spaces where slug = 'audit-room'").Scan(&spaceID); err != nil {
		t.Fatal(err)
	}
	stored := func() string {
		t.Helper()
		var c string
		if err := pool.QueryRow(ctx, "select passcode from spaces where id = $1", spaceID).Scan(&c); err != nil {
			t.Fatal(err)
		}
		return c
	}
	audits := func() []string {
		t.Helper()
		rows, err := pool.Query(ctx, `select action from org_audit_log
			where space_id = $1 and space_slug = 'audit-room' and actor_id = $2 and action like 'space.passcode.%' order by created_at`, spaceID, ownerID)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var a string
			_ = rows.Scan(&a)
			out = append(out, a)
		}
		var all int
		_ = pool.QueryRow(ctx, "select count(*) from org_audit_log where space_id = $1 and action like 'space.passcode.%'", spaceID).Scan(&all)
		if all != len(out) {
			t.Fatalf("%d passcode audit rows, %d of them the owner's", all, len(out))
		}
		return out
	}
	path := "/api/orgs/default/spaces/audit-room/passcode"
	deny := func(body string) {
		t.Helper()
		before := stored()
		if resp, _ := doJSON(t, srv, "POST", path, body, member); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("member %s = %d, want 403", body, resp.StatusCode)
		}
		if stored() != before {
			t.Fatalf("member %s changed the code", body)
		}
	}
	allow := func(body string, want ...string) {
		t.Helper()
		if resp, _ := doJSON(t, srv, "POST", path, body, owner); resp.StatusCode != http.StatusOK {
			t.Fatalf("owner %s = %d, want 200", body, resp.StatusCode)
		}
		if got := strings.Join(audits(), ","); got != strings.Join(want, ",") {
			t.Fatalf("audit actions = %s, want %s", got, strings.Join(want, ","))
		}
	}

	deny("{}")
	deny(`{"open":true}`)
	allow("{}", "space.passcode.rotate")
	allow(`{"open":true}`, "space.passcode.rotate", "space.passcode.remove")
	deny("{}") // a member cannot protect the open space
	allow("{}", "space.passcode.rotate", "space.passcode.remove", "space.passcode.protect")

	// An audit write that fails takes the change back with it.
	if _, err := pool.Exec(ctx, `
		create or replace function refuse_audit() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$;
		create trigger refuse_audit before insert on org_audit_log for each row execute function refuse_audit()`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "drop trigger if exists refuse_audit on org_audit_log; drop function if exists refuse_audit()")
	})
	before := stored()
	if resp, _ := doJSON(t, srv, "POST", path, "{}", owner); resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("rotate with a failing audit = %d, want 500", resp.StatusCode)
	}
	if stored() != before {
		t.Fatal("the code changed although its audit row was refused")
	}
}
