package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func lookupJoinCode(t *testing.T, srv *httptest.Server, body string, cookie *http.Cookie) (int, string) {
	t.Helper()
	return rawPost(t, srv, "/api/join-codes/lookup", body, cookie)
}

func protectedSpace(t *testing.T, srv *httptest.Server, name string) (owner *http.Cookie, slug, code string) {
	t.Helper()
	owner = signup(t, srv, "Owner")
	_, sp := createSpace(t, srv, name, owner)
	return owner, sp["slug"].(string), sp["passcode"].(string)
}

func TestJoinCodeLookupHitReturnsOnlyTheAddressAndAOneUseHandle(t *testing.T) {
	srv := testServer(t)
	_, slug, code := protectedSpace(t, srv, "Lookup Hit")
	if len(code) != 8 {
		t.Fatalf("a new space got a %d-character code, want 8", len(code))
	}

	// Pasted the way people paste it: lower case, with a separator.
	status, raw := lookupJoinCode(t, srv, `{"code":"`+code[:4]+"-"+code[4:]+`"}`, nil)
	if status != http.StatusOK {
		t.Fatalf("lookup = %d (%s), want 200", status, raw)
	}
	var got map[string]string
	if err := json.Unmarshal([]byte(raw), &got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 || got["org"] != "default" || got["space"] != slug ||
		got["path"] != "/o/default/s/"+slug || got["handle"] == "" {
		t.Fatalf("lookup body = %v, want exactly org, space, path and handle", got)
	}

	path := "/api/orgs/default/spaces/" + slug + "/join"
	if s, _ := rawPost(t, srv, path, `{"handle":"`+got["handle"]+`"}`, signup(t, srv, "First")); s != http.StatusNoContent {
		t.Fatalf("joining with the handle = %d, want 204", s)
	}
	if s, _ := rawPost(t, srv, path, `{"handle":"`+got["handle"]+`"}`, signup(t, srv, "Second")); s != http.StatusForbidden {
		t.Fatalf("a spent handle joined again: %d, want 403", s)
	}
}

func TestJoinCodeLookupMissesAreByteIdentical(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test"})
	owner, slug, removed := protectedSpace(t, srv, "Removed Code")
	if s, _ := rawPost(t, srv, "/api/orgs/default/spaces/"+slug+"/passcode", `{"open":true}`, owner); s != http.StatusOK {
		t.Fatalf("open the space: %d", s)
	}
	_, legacy, _ := protectedSpace(t, srv, "Six Characters")
	if _, err := pool.Exec(context.Background(), "update spaces set passcode = 'ACDEFG' where slug = $1", legacy); err != nil {
		t.Fatal(err)
	}

	off := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test", DisableJoinCodeLookup: true})
	_, _, live := protectedSpace(t, off, "Switched Off")

	cases := []struct {
		name string
		srv  *httptest.Server
		body string
	}{
		{"unknown", srv, `{"code":"ZZZZZZZZ"}`},
		{"unknown in the alphabet", srv, `{"code":"ACDEFGHJ"}`},
		{"removed", srv, `{"code":"` + removed + `"}`},
		{"open space", srv, `{"code":""}`},
		{"malformed code", srv, `{"code":"!!"}`},
		{"malformed body", srv, `not json`},
		{"6-character code", srv, `{"code":"ACDEFG"}`},
		{"lookup switched off", off, `{"code":"` + live + `"}`},
	}
	for _, c := range cases {
		status, body := lookupJoinCode(t, c.srv, c.body, nil)
		if status != http.StatusNotFound || body != joinCodeMiss+"\n" {
			t.Errorf("%s: got %d %q, want the shared 404", c.name, status, body)
		}
	}
}

// Twenty a client per hour, whether the codes exist or not, shared by every
// replica on the database, and a hit hands its charge back.
func TestJoinCodeLookupThrottle(t *testing.T) {
	pool := testPool(t)
	a := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test"})
	b := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test"})
	_, _, code := protectedSpace(t, a, "Throttled Lookup")
	hit := `{"code":"` + code + `"}`

	for i := range 5 {
		if s, _ := lookupJoinCode(t, a, hit, nil); s != http.StatusOK {
			t.Fatalf("hit %d = %d, want 200", i+1, s)
		}
	}
	for i := range lookupAttemptLimit {
		srv := a
		if i%2 == 1 {
			srv = b
		}
		if s, _ := lookupJoinCode(t, srv, `{"code":"ZZZZZZZZ"}`, nil); s != http.StatusNotFound {
			t.Fatalf("miss %d = %d, want 404 (hits did not refund, or the budget is too small)", i+1, s)
		}
	}
	for _, body := range []string{hit, `{"code":"ZZZZZZZZ"}`} {
		for _, srv := range []*httptest.Server{a, b} {
			if s, _ := lookupJoinCode(t, srv, body, nil); s != http.StatusTooManyRequests {
				t.Fatalf("lookup past the budget with %s = %d, want 429", body, s)
			}
		}
	}
	// The door keeps its own budget.
	if !(&attemptLimiter{pool: pool, limit: passcodeAttemptLimit, window: passcodeAttemptWindow}).take(context.Background(), "127.0.0.1|door") {
		t.Fatal("the lookup budget spilled into the door's")
	}
}

func TestJoinCodeLookupAllowsALinkGuest(t *testing.T) {
	srv := testServer(t)
	_, _, guest := mintAndRedeem(t, srv, "Guest Room")
	_, _, code := protectedSpace(t, srv, "Guest Lookup")
	if s, body := lookupJoinCode(t, srv, `{"code":"`+code+`"}`, guest); s != http.StatusOK {
		t.Fatalf("link guest lookup = %d (%s), want 200", s, body)
	}
}

func TestRotateNeverWritesADuplicateCode(t *testing.T) {
	srv := testServer(t)
	_, _, taken := protectedSpace(t, srv, "Holder")
	owner, slug, before := protectedSpace(t, srv, "Rotator")
	rotate := "/api/orgs/default/spaces/" + slug + "/passcode"

	// Collide twice, then draw something fresh.
	draws := []string{taken, taken}
	passcodeSource = func() string {
		if len(draws) > 0 {
			c := draws[0]
			draws = draws[1:]
			return c
		}
		return newPasscode()
	}
	t.Cleanup(func() { passcodeSource = newPasscode })
	resp, body := doJSON(t, srv, "POST", rotate, "{}", owner)
	if resp.StatusCode != http.StatusOK || body["passcode"] == taken || body["passcode"] == before {
		t.Fatalf("rotate after collisions = %d %v", resp.StatusCode, body)
	}

	// Always colliding: refuse rather than share.
	passcodeSource = func() string { return taken }
	if resp, _ := doJSON(t, srv, "POST", rotate, "{}", owner); resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("rotate with only colliding codes = %d, want 500", resp.StatusCode)
	}
	if s, _ := lookupJoinCode(t, srv, `{"code":"`+taken+`"}`, nil); s != http.StatusOK {
		t.Fatal("the original holder lost its code")
	}
	if s, _ := lookupJoinCode(t, srv, `{"code":"`+body["passcode"].(string)+`"}`, nil); s != http.StatusOK {
		t.Fatal("a failed rotation disturbed the space's current code")
	}
}

func TestDoorStillAcceptsASixCharacterCode(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test"})
	_, slug, _ := protectedSpace(t, srv, "Legacy Door")
	if _, err := pool.Exec(context.Background(), "update spaces set passcode = 'K7MR4X' where slug = $1", slug); err != nil {
		t.Fatal(err)
	}
	if s, body := rawPost(t, srv, "/api/orgs/default/spaces/"+slug+"/join", `{"passcode":"k7mr-4x"}`, signup(t, srv, "Joiner")); s != http.StatusNoContent {
		t.Fatalf("6-character code at the door = %d (%s), want 204", s, body)
	}
}

// proxiedServer trusts X-Forwarded-For from the test client, so a test can
// choose the client address each request comes from.
func proxiedServer(t *testing.T, pool *pgxpool.Pool) *httptest.Server {
	return testServerWith(t, pool, Options{
		AllowedOrigin:     testOrigin,
		TrustProxyHeaders: true,
		TrustedProxyCIDRs: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32"), netip.MustParsePrefix("::1/128")},
	})
}

func postFrom(t *testing.T, srv *httptest.Server, from, path, body string, cookie *http.Cookie) (int, string, string) {
	t.Helper()
	req, err := http.NewRequest("POST", srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-For", from)
	if cookie != nil {
		req.AddCookie(cookie)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, resp.Header.Get("Content-Type"), readBody(t, resp)
}

const (
	sameSixtyFourA = "2001:db8:1:2::1"
	sameSixtyFourB = "2001:db8:1:2:ffff:ffff:ffff:fffe"
	nextSixtyFour  = "2001:db8:1:3::1"
)

func TestJoinCodeLookupBudgetIsPerIPv6SlashSixtyFour(t *testing.T) {
	srv := proxiedServer(t, testPool(t))
	miss := `{"code":"ZZZZZZZZ"}`
	for i := range lookupAttemptLimit {
		if s, _, _ := postFrom(t, srv, sameSixtyFourA, "/api/join-codes/lookup", miss, nil); s != http.StatusNotFound {
			t.Fatalf("miss %d = %d, want 404", i+1, s)
		}
	}
	if s, _, _ := postFrom(t, srv, sameSixtyFourB, "/api/join-codes/lookup", miss, nil); s != http.StatusTooManyRequests {
		t.Fatalf("a second address in the same /64 = %d, want 429", s)
	}
	if s, _, _ := postFrom(t, srv, nextSixtyFour, "/api/join-codes/lookup", miss, nil); s != http.StatusNotFound {
		t.Fatalf("a neighboring /64 = %d, want 404 from its own budget", s)
	}
}

func TestDoorBudgetIsPerIPv6SlashSixtyFour(t *testing.T) {
	srv := proxiedServer(t, testPool(t))
	_, slug, _ := protectedSpace(t, srv, "Door Sixty Four")
	guesser := signup(t, srv, "Guesser")
	door := "/api/orgs/default/spaces/" + slug + "/join"
	wrong := `{"passcode":"ZZZZZZZZ"}`
	for i := range passcodeAttemptLimit {
		if s, _, _ := postFrom(t, srv, sameSixtyFourA, door, wrong, guesser); s != http.StatusForbidden {
			t.Fatalf("guess %d = %d, want 403", i+1, s)
		}
	}
	if s, _, _ := postFrom(t, srv, sameSixtyFourB, door, wrong, guesser); s != http.StatusTooManyRequests {
		t.Fatalf("a second address in the same /64 = %d, want 429", s)
	}
	if s, _, _ := postFrom(t, srv, nextSixtyFour, door, wrong, guesser); s != http.StatusForbidden {
		t.Fatalf("a neighboring /64 = %d, want 403 from its own budget", s)
	}
}

func TestJoinCodeLookupGlobalMissCapFailsClosed(t *testing.T) {
	pool := testPool(t)
	srv := proxiedServer(t, pool)
	_, _, code := protectedSpace(t, srv, "Capped Lookup")
	old := lookupGlobalLimit
	lookupGlobalLimit = 3
	t.Cleanup(func() { lookupGlobalLimit = old })
	hit, miss := `{"code":"`+code+`"}`, `{"code":"ZZZZZZZZ"}`
	lookup := func(from, body string) (int, string, string) {
		return postFrom(t, srv, from, "/api/join-codes/lookup", body, nil)
	}

	// More hits than the cap: hits never spend it.
	for i := range lookupGlobalLimit + 2 {
		if s, _, _ := lookup("192.0.2.1", hit); s != http.StatusOK {
			t.Fatalf("hit %d = %d, want 200", i+1, s)
		}
	}
	// Misses from different clients fill it.
	for i := range lookupGlobalLimit {
		if s, _, _ := lookup(fmt.Sprintf("192.0.2.%d", 10+i), miss); s != http.StatusNotFound {
			t.Fatalf("miss %d = %d, want 404", i+1, s)
		}
	}
	// A fresh client is refused, and a valid code is indistinguishable.
	hs, hct, hb := lookup("198.51.100.7", hit)
	ms, mct, mb := lookup("198.51.100.7", miss)
	if hs != http.StatusTooManyRequests || hs != ms || hct != mct || hb != mb {
		t.Fatalf("past the cap: hit = %d %q %q, miss = %d %q %q; want identical 429s", hs, hct, hb, ms, mct, mb)
	}

	// The global refusals did not spend that client's own budget.
	lookupGlobalLimit = old
	if _, err := pool.Exec(context.Background(), "delete from passcode_attempts where client_digest = $1", attemptDigest(lookupGlobalKey)); err != nil {
		t.Fatal(err)
	}
	for i := range lookupAttemptLimit {
		if s, _, _ := lookup("198.51.100.7", miss); s != http.StatusNotFound {
			t.Fatalf("miss %d after the cap reset = %d, want 404 (the global refusals were charged to the client)", i+1, s)
		}
	}
}
