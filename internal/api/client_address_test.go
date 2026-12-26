package api

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
)

func clientKeyThrough(next http.Handler, remote string, headers map[string]string) string {
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = remote
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	rec := httptest.NewRecorder()
	next.ServeHTTP(rec, req.WithContext(req.Context()))
	return rec.Header().Get("X-Test-Client-Key")
}

func keyHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Test-Client-Key", clientKey(r))
	})
}

func prefixes(values ...string) []netip.Prefix {
	out := make([]netip.Prefix, len(values))
	for i, value := range values {
		out[i] = netip.MustParsePrefix(value)
	}
	return out
}

func TestTrustedProxyHeadersSelectsFirstUntrustedHop(t *testing.T) {
	h := trustedProxyHeaders(prefixes("10.0.0.0/8", "2001:db8:ffff::/48"), nil)(keyHandler())
	got := clientKeyThrough(h, "10.0.0.8:443", map[string]string{
		"X-Forwarded-For": "198.51.100.7, 2001:db8:ffff::4, 10.0.0.9",
	})
	if got != "198.51.100.7" {
		t.Fatalf("client key = %q, want 198.51.100.7", got)
	}
}

func TestTrustedProxyHeadersRejectsUntrustedImmediatePeer(t *testing.T) {
	h := trustedProxyHeaders(prefixes("10.0.0.0/8"), nil)(keyHandler())
	got := clientKeyThrough(h, "203.0.113.9:8443", map[string]string{"X-Forwarded-For": "198.51.100.7"})
	if got != "203.0.113.9" {
		t.Fatalf("client key = %q, want socket peer", got)
	}
}

func TestTrustedProxyHeadersNormalizesAddressesAndPorts(t *testing.T) {
	h := trustedProxyHeaders(prefixes("10.0.0.0/8"), nil)(keyHandler())
	got := clientKeyThrough(h, "[::ffff:10.0.0.8]:443", map[string]string{"X-Forwarded-For": "[2001:db8::7]:9443"})
	if got != "2001:db8::7" {
		t.Fatalf("client key = %q, want normalized IPv6", got)
	}
}

func TestTrustedProxyHeadersNormalizesIPv4MappedCIDRs(t *testing.T) {
	h := trustedProxyHeaders(prefixes("::ffff:10.0.0.0/104"), nil)(keyHandler())
	got := clientKeyThrough(h, "10.1.2.3:443", map[string]string{"X-Forwarded-For": "198.51.100.7"})
	if got != "198.51.100.7" {
		t.Fatalf("client key = %q, want forwarded client through normalized mapped CIDR", got)
	}
}

func TestTrustedProxyHeadersNormalizesIPv6Zone(t *testing.T) {
	h := trustedProxyHeaders(prefixes("fe80::/10"), nil)(keyHandler())
	got := clientKeyThrough(h, "[fe80::1%eth0]:443", map[string]string{"X-Forwarded-For": "2001:db8::7"})
	if got != "2001:db8::7" {
		t.Fatalf("client key = %q, want forwarded client through zoned IPv6 proxy", got)
	}
}

func TestTrustedProxyHeadersIgnoresMalformedChain(t *testing.T) {
	h := trustedProxyHeaders(prefixes("10.0.0.0/8"), nil)(keyHandler())
	got := clientKeyThrough(h, "10.0.0.8:443", map[string]string{"X-Forwarded-For": "198.51.100.7, garbage"})
	if got != "10.0.0.8" {
		t.Fatalf("client key = %q, want socket peer", got)
	}
}

func TestTrustedProxyHeadersIgnoresAlternateHeaders(t *testing.T) {
	h := trustedProxyHeaders(prefixes("10.0.0.0/8"), nil)(keyHandler())
	got := clientKeyThrough(h, "10.0.0.8:443", map[string]string{
		"X-Real-IP":      "198.51.100.7",
		"True-Client-IP": "192.0.2.4",
	})
	if got != "10.0.0.8" {
		t.Fatalf("client key = %q, want socket peer", got)
	}
}

func TestTrustedProxyHeadersRejectsDuplicateFieldLines(t *testing.T) {
	h := trustedProxyHeaders(prefixes("10.0.0.0/8"), nil)(keyHandler())
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "10.0.0.8:443"
	req.Header.Add("X-Forwarded-For", "198.51.100.7")
	req.Header.Add("X-Forwarded-For", "192.0.2.4")
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if got := rec.Header().Get("X-Test-Client-Key"); got != "10.0.0.8" {
		t.Fatalf("client key = %q, want verified socket peer", got)
	}
}

// Every budget counted by address uses throttleKey.
func TestAddressBudgetsArePerIPv6SlashSixtyFour(t *testing.T) {
	const form = "application/x-www-form-urlencoded"
	for _, tc := range []struct {
		name, path, contentType string
		limit, allowed          int
		// body prepares the server and returns each request's body.
		body func(t *testing.T, srv *httptest.Server) (func() string, *http.Cookie)
	}{
		{"open signup", "/api/me", "application/json", 2, http.StatusCreated,
			func(*testing.T, *httptest.Server) (func() string, *http.Cookie) {
				return func() string { return `{"name":"Ada"}` }, nil
			}},
		{"link redemption", "/api/links/redeem", "application/json", 2, http.StatusCreated,
			func(t *testing.T, srv *httptest.Server) (func() string, *http.Cookie) {
				fac := signup(t, srv, "Fay")
				_, sp := createSpace(t, srv, "Link Sixty Four", fac)
				_, sess := createSession(t, srv, sp["slug"].(string), "poker", "Room", fac)
				_, minted := mintLink(t, srv, sess["id"].(string), fac)
				body := `{"name":"Gus","token":"` + minted["token"].(string) + `"}`
				return func() string { return body }, nil
			}},
		{"wrong link token", "/api/links/preview", "application/json", passcodeAttemptLimit, http.StatusNotFound,
			func(*testing.T, *httptest.Server) (func() string, *http.Cookie) {
				_, token := newVerifier(t)
				return func() string { return `{"token":"` + token + `"}` }, nil
			}},
		{"embed handoff", "/api/embed/handoff", "application/json", 10, http.StatusCreated,
			func(t *testing.T, _ *httptest.Server) (func() string, *http.Cookie) {
				return func() string {
					_, challenge := newVerifier(t)
					return `{"provider":"meet","challenge":"` + challenge + `"}`
				}, nil
			}},
		{"embed code", "/embed/signin", form, passcodeAttemptLimit, http.StatusForbidden,
			func(t *testing.T, srv *httptest.Server) (func() string, *http.Cookie) {
				ada := signup(t, srv, "Ada")
				_, challenge, _ := startHandoff(t, srv)
				body := url.Values{"c": {challenge}, "code": {"ZZZ-ZZZ"}}.Encode()
				return func() string { return body }, ada
			}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := testServerWith(t, testPool(t), Options{
				AllowedOrigin:     testOrigin,
				TrustProxyHeaders: true,
				TrustedProxyCIDRs: prefixes("127.0.0.1/32", "::1/128"),
				EmbedProviders:    []EmbedProvider{testMeet},
				Limits:            Limits{IdentityIPHourly: 2, LinkRedemptionIPHourly: 2},
			})
			body, cookie := tc.body(t, srv)
			post := func(from string) int {
				t.Helper()
				req, err := http.NewRequest("POST", srv.URL+tc.path, strings.NewReader(body()))
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("Content-Type", tc.contentType)
				req.Header.Set("Origin", testOrigin)
				req.Header.Set("X-Forwarded-For", from)
				if cookie != nil {
					req.AddCookie(cookie)
				}
				resp, err := srv.Client().Do(req)
				if err != nil {
					t.Fatal(err)
				}
				resp.Body.Close()
				return resp.StatusCode
			}
			for i := range tc.limit {
				if got := post(sameSixtyFourA); got != tc.allowed {
					t.Fatalf("request %d = %d, want %d", i+1, got, tc.allowed)
				}
			}
			if got := post(sameSixtyFourB); got != http.StatusTooManyRequests {
				t.Errorf("a second address in the same /64 = %d, want 429", got)
			}
			if got := post(nextSixtyFour); got != tc.allowed {
				t.Errorf("a neighboring /64 = %d, want %d from its own budget", got, tc.allowed)
			}
		})
	}
}
