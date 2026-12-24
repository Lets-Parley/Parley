package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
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

// Off and a miss answer an anonymous caller alike in status, headers and body.
func TestJoinCodeLookupOffLooksLikeAMissInFull(t *testing.T) {
	pool := testPool(t)
	answer := func(off bool) string {
		srv := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test", DisableJoinCodeLookup: off})
		resp, err := srv.Client().Post(srv.URL+"/api/join-codes/lookup", "application/json", strings.NewReader(`{"code":"ACDEFGHJ"}`))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		resp.Header.Del("Date")
		resp.Header.Del("X-Request-Id")
		body, _ := io.ReadAll(resp.Body)
		return fmt.Sprint(resp.StatusCode, resp.Header, string(body))
	}
	if miss, off := answer(false), answer(true); miss != off || !strings.HasPrefix(off, "404") {
		t.Errorf("a miss answers %q, a switched-off lookup %q; want the same 404", miss, off)
	}
}

// An account learns whether lookup is on. A caller with no session, a link
// guest and an embedded session do not.
func TestMeSaysWhetherJoinCodeLookupIsOn(t *testing.T) {
	pool := testPool(t)
	for _, off := range []bool{false, true} {
		opts := Options{AllowedOrigin: testOrigin, EmbedProviders: []EmbedProvider{testMeet}}
		opts.DisableJoinCodeLookup = off
		srv := testServerWith(t, pool, opts)
		ada := signup(t, srv, "Ada")
		for _, c := range []struct{ method, path, body string }{
			{"GET", "/api/me", ""},
			{"PATCH", "/api/me/avatar", `{"icon":"ada"}`},
		} {
			if _, me := doJSON(t, srv, c.method, c.path, c.body, ada); me["joinCodeLookup"] != !off {
				t.Errorf("off=%v: %s %s joinCodeLookup = %v, want %v", off, c.method, c.path, me["joinCodeLookup"], !off)
			}
		}
		_, _, guest := mintAndRedeem(t, srv, fmt.Sprintf("Guest Room %v", off))
		without := map[string]map[string]any{}
		_, without["no session"] = doJSON(t, srv, "GET", "/api/me", "", nil)
		_, without["new identity"] = doJSON(t, srv, "POST", "/api/me", `{"name":"New"}`, nil)
		_, without["link guest"] = doJSON(t, srv, "GET", "/api/me", "", guest)
		_, without["link guest avatar"] = doJSON(t, srv, "PATCH", "/api/me/avatar", `{"icon":"ada"}`, guest)
		req, _ := http.NewRequest("GET", srv.URL+"/api/me", nil)
		req.Header.Set("Authorization", "Bearer "+embedToken(t, srv, ada))
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var embedded map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&embedded)
		resp.Body.Close()
		if embedded["id"] == nil {
			t.Fatalf("embedded GET /api/me = %d %v, want the account", resp.StatusCode, embedded)
		}
		without["embedded session"] = embedded
		for who, me := range without {
			if v, ok := me["joinCodeLookup"]; ok || len(me) == 0 {
				t.Errorf("off=%v: %s got joinCodeLookup = %v in %v, want it left out", off, who, v, me)
			}
		}
		if _, me := doJSON(t, srv, "POST", "/api/me", `{"name":"Ada L"}`, ada); me["joinCodeLookup"] != !off {
			t.Errorf("off=%v: rename joinCodeLookup = %v, want %v", off, me["joinCodeLookup"], !off)
		}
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

func shrinkLookupGlobalLimit(t *testing.T, n int) {
	old := lookupGlobalLimit
	lookupGlobalLimit = n
	t.Cleanup(func() { lookupGlobalLimit = old })
}

func TestJoinCodeLookupGlobalCapFailsClosed(t *testing.T) {
	pool := testPool(t)
	srv := proxiedServer(t, pool)
	_, _, code := protectedSpace(t, srv, "Capped Lookup")
	shrinkLookupGlobalLimit(t, 3)
	hit, miss := `{"code":"`+code+`"}`, `{"code":"ZZZZZZZZ"}`
	lookup := func(from, body string) (int, string, string) {
		return postFrom(t, srv, from, "/api/join-codes/lookup", body, nil)
	}

	// Hits and misses from different clients both spend the cap.
	if s, _, _ := lookup("192.0.2.1", hit); s != http.StatusOK {
		t.Fatalf("hit = %d, want 200", s)
	}
	for i := range 2 {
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
	lookupGlobalLimit = 1000
	if _, err := pool.Exec(context.Background(), "delete from passcode_attempts where client_digest = $1", attemptDigest(lookupGlobalKey)); err != nil {
		t.Fatal(err)
	}
	for i := range lookupAttemptLimit {
		if s, _, _ := lookup("198.51.100.7", miss); s != http.StatusNotFound {
			t.Fatalf("miss %d after the cap reset = %d, want 404 (the global refusals were charged to the client)", i+1, s)
		}
	}
}

func TestJoinCodeLookupGlobalCapAdmitsExactlyTheLastSlot(t *testing.T) {
	pool := testPool(t)
	srv := proxiedServer(t, pool)
	_, _, code := protectedSpace(t, srv, "Last Slot")
	shrinkLookupGlobalLimit(t, 3)
	global := &attemptLimiter{pool: pool, limit: lookupGlobalLimit, window: lookupAttemptWindow}
	for range lookupGlobalLimit - 1 {
		if !global.take(context.Background(), lookupGlobalKey) {
			t.Fatal("the global budget ran out early")
		}
	}

	const n = 8
	type result struct {
		status    int
		ctype, bd string
	}
	results := make([]result, n)
	var wg sync.WaitGroup
	for i := range n {
		// Valid codes race for the slot, so a hit must spend it too; an
		// unknown code follows once they are done.
		body := `{"code":"` + code + `"}`
		wg.Go(func() {
			s, ct, b := postFrom(t, srv, fmt.Sprintf("203.0.113.%d", i+1), "/api/join-codes/lookup", body, nil)
			results[i] = result{s, ct, b}
		})
	}
	wg.Wait()
	s, ct, b := postFrom(t, srv, "203.0.113.200", "/api/join-codes/lookup", `{"code":"ZZZZZZZZ"}`, nil)
	results = append(results, result{s, ct, b})
	admitted := 0
	var refused *result
	for i := range results {
		r := &results[i]
		if r.status != http.StatusTooManyRequests {
			admitted++
			continue
		}
		if refused != nil && *refused != *r {
			t.Fatalf("429s differ: %+v vs %+v", *refused, *r)
		}
		refused = r
	}
	if admitted != 1 {
		t.Fatalf("%d lookups admitted at the last slot, want exactly 1: %+v", admitted, results)
	}
}

func TestJoinCodeLookupGlobalCapFailsClosedOnADatabaseError(t *testing.T) {
	pool := testPool(t)
	srv := proxiedServer(t, pool)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, fmt.Sprintf(`
		create or replace function test_fail_lookup_global() returns trigger language plpgsql as $$
		begin
			if new.client_digest = decode('%x', 'hex') then raise exception 'global budget unavailable'; end if;
			return new;
		end $$;
		create trigger test_fail_lookup_global before insert on passcode_attempts
			for each row execute function test_fail_lookup_global()`, attemptDigest(lookupGlobalKey))); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, "drop trigger if exists test_fail_lookup_global on passcode_attempts; drop function if exists test_fail_lookup_global()")
	})
	if s, _, _ := postFrom(t, srv, "192.0.2.50", "/api/join-codes/lookup", `{"code":"ZZZZZZZZ"}`, nil); s != http.StatusTooManyRequests {
		t.Fatalf("lookup with an uncountable global budget = %d, want 429", s)
	}
}
