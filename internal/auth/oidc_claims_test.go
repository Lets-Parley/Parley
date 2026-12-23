package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"
	"testing"
)

// signInWith runs a whole sign-in against the fake provider and hands back the
// identity it produced, so the claim shapes are exercised through the same
// verification production uses rather than against a parser in isolation.
func signInWith(t *testing.T, orgClaim string, extra map[string]any) Identity {
	t.Helper()
	idp := newFakeIdP(t)
	idp.extra = extra
	idp.nonce = "n-1"
	p := New(Config{
		Issuer:      idp.URL,
		ClientID:    "parley-test",
		RedirectURL: "http://example.test/auth/callback",
		OrgClaim:    orgClaim,
	})
	ident, err := p.Exchange(context.Background(), "code", "verifier", "n-1")
	if err != nil {
		t.Fatalf("exchange: %v", err)
	}
	return ident
}

func TestExchangeReadsTheOrgClaimInEveryShape(t *testing.T) {
	for _, tc := range []struct {
		name  string
		claim string
		extra map[string]any
		want  []string
	}{
		{"an array of strings", "", map[string]any{"groups": []any{"platform", "design"}}, []string{"platform", "design"}},
		{"a bare string", "", map[string]any{"groups": "platform"}, []string{"platform"}},
		{"absent", "", nil, nil},
		{"null", "", map[string]any{"groups": nil}, nil},
		{"an empty string", "", map[string]any{"groups": ""}, nil},
		{"a configured claim name", "roles", map[string]any{"roles": []any{"platform"}, "groups": []any{"ignored"}}, []string{"platform"}},
		// A provider that sends numbers or objects in the array is not a
		// reason to fail a sign-in, and not a reason to invent a value.
		{"mixed types", "", map[string]any{"groups": []any{"platform", 7, map[string]any{"id": "x"}}}, []string{"platform"}},
		// Entra's >200-group overage: the claim is replaced by a pointer to
		// the Graph API, so there is nothing to map. Nobody gains membership.
		{"an Entra overage pointer", "", map[string]any{
			"_claim_names":   map[string]any{"groups": "src1"},
			"_claim_sources": map[string]any{"src1": map[string]any{"endpoint": "https://graph.microsoft.com/v1.0/me/getMemberObjects"}},
		}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := signInWith(t, tc.claim, tc.extra).OrgClaims
			if !slices.Equal(got, tc.want) {
				t.Errorf("OrgClaims = %v, want %v", got, tc.want)
			}
		})
	}
}

// A claim Parley cannot decode does not fail a sign-in. It leaves one warning
// that names the claim, and never anything the provider sent about the person.
func TestExchangeWarnsOnceWhenClaimsDoNotDecode(t *testing.T) {
	for _, tc := range []struct {
		name  string
		extra map[string]any
		// claim is the claim the warning must name; empty means no warning.
		claim string
	}{
		{"claims that decode", map[string]any{"email": "sentinel-770077@example.test"}, ""},
		{"a claim of the wrong type", map[string]any{"name": 770077}, "name"},
		{"several of the wrong type", map[string]any{"name": 770077, "preferred_username": 770077, "email": []any{"sentinel-770077"}}, "email"},
		{"a number the full claim set cannot hold", map[string]any{"sentinel-key": json.Number("770077e999")}, "unknown"},
		{"both decodes failing", map[string]any{"name": 770077, "sentinel-key": json.Number("770077e999")}, "name"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			prev := slog.Default()
			slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
			t.Cleanup(func() { slog.SetDefault(prev) })

			extra := map[string]any{"sub": "sentinel-subject", "groups": []any{"platform"}}
			for k, v := range tc.extra {
				extra[k] = v
			}
			ident := signInWith(t, "", extra)
			if ident.Subject != "sentinel-subject" || !slices.Equal(ident.OrgClaims, []string{"platform"}) {
				t.Errorf("identity = %+v, want the subject and groups kept", ident)
			}

			out := logs.String()
			want := 1
			if tc.claim == "" {
				want = 0
			}
			if got := strings.Count(out, "level=WARN"); got != want {
				t.Fatalf("got %d warnings, want %d: %s", got, want, out)
			}
			if tc.claim != "" && !strings.Contains(out, "claim="+tc.claim+"\n") {
				t.Errorf("the warning does not name claim %q: %s", tc.claim, out)
			}
			for _, leak := range []string{"sentinel", "770077", "platform"} {
				if strings.Contains(out, leak) {
					t.Errorf("the warning carries %q from the token: %s", leak, out)
				}
			}
		})
	}
}
