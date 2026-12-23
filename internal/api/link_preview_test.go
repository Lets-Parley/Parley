package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/store"
)

// preview posts a token to the preview route and hands back the response with
// its body as raw text.
func preview(t *testing.T, srv *httptest.Server, token string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest("POST", srv.URL+"/api/links/preview", strings.NewReader(`{"token":"`+token+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp, readBody(t, resp)
}

func mustExec(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

// linkWrites counts everything a redemption leaves behind.
func linkWrites(t *testing.T, pool *pgxpool.Pool) (n [6]int) {
	t.Helper()
	err := pool.QueryRow(context.Background(), `select
		(select coalesce(sum(redemptions), 0) from session_links),
		(select count(*) from users),
		(select count(*) from session_tokens),
		(select coalesce(sum(count), 0) from identity_creation_buckets),
		(select coalesce(sum(count), 0) from identity_creation_global_buckets),
		(select count(*) from org_audit_log)`).Scan(&n[0], &n[1], &n[2], &n[3], &n[4], &n[5])
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func TestPreviewLinkShowsOnlyTheTitleAndSpendsNothing(t *testing.T) {
	srv, pool := quotaServer(t, Limits{})
	fac, _, id := setupSession(t, srv, "Preview Space")
	_, minted := mintLink(t, srv, id, fac)
	token := minted["token"].(string)
	// One use left: a preview that spent it would leave the redemption nothing.
	mustExec(t, pool, "update session_links set redemptions = $1", store.LinkRedemptionCap-1)

	logs := captureDefaultJSON(t)
	before := linkWrites(t, pool)
	// More previews than the guessing budget allows wrong tokens.
	for range passcodeAttemptLimit + 2 {
		resp, body := preview(t, srv, token)
		if resp.StatusCode != http.StatusOK || strings.TrimSpace(body) != `{"title":"Sprint 12"}` {
			t.Fatalf("preview = %d %s, want 200 with the title alone", resp.StatusCode, body)
		}
		if got := resp.Header.Get("Cache-Control"); got != "no-store" {
			t.Errorf("Cache-Control = %q, want no-store", got)
		}
		if got := resp.Header.Values("Set-Cookie"); len(got) != 0 {
			t.Errorf("preview set a cookie: %v", got)
		}
	}
	if after := linkWrites(t, pool); after != before {
		t.Errorf("preview wrote something: %v, want %v", after, before)
	}
	if out := logs.String(); strings.Contains(out, token) || strings.Contains(out, "Sprint 12") {
		t.Errorf("preview logged the token or the title: %s", out)
	}

	if resp, body, cookie := redeem(t, srv, token, "Gus"); resp.StatusCode != http.StatusCreated || cookie == nil {
		t.Fatalf("redeeming the last use after previews = %d (%v), want 201", resp.StatusCode, body)
	}
}

// Whatever is wrong with a link, a preview answers with the same status,
// headers and bytes, so it cannot tell a holder that a dead token was once real.
func TestPreviewLinkRefusalsAreIdentical(t *testing.T) {
	srv, pool := quotaServer(t, Limits{})
	unknown, _ := store.NewToken()

	var wantBody string
	var wantHeader http.Header
	for _, tc := range []struct {
		name string
		// token overrides the minted one; kill breaks the minted link.
		token  string
		kill   func(t *testing.T, sessionID, linkID string, fac *http.Cookie)
		redeem int
	}{
		{name: "unknown", token: unknown, redeem: http.StatusNotFound},
		{name: "malformed", token: "not-a-token!!", redeem: http.StatusNotFound},
		{name: "expired", redeem: http.StatusNotFound, kill: func(t *testing.T, _, linkID string, _ *http.Cookie) {
			mustExec(t, pool, "update session_links set expires_at = now() - interval '1 second' where id = $1", linkID)
		}},
		{name: "revoked", redeem: http.StatusNotFound, kill: func(t *testing.T, id, linkID string, fac *http.Cookie) {
			if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", fac); resp.StatusCode != http.StatusNoContent {
				t.Fatalf("revoke: %d", resp.StatusCode)
			}
		}},
		{name: "used up", redeem: http.StatusNotFound, kill: func(t *testing.T, _, linkID string, _ *http.Cookie) {
			mustExec(t, pool, "update session_links set redemptions = $2 where id = $1", linkID, store.LinkRedemptionCap)
		}},
		// Redeeming still opens an ended room read-only. Only its preview is refused.
		{name: "room ended", redeem: http.StatusCreated, kill: func(t *testing.T, id, _ string, fac *http.Cookie) {
			if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
				t.Fatalf("end the room: %d", resp.StatusCode)
			}
		}},
		{name: "room deleted", redeem: http.StatusNotFound, kill: func(t *testing.T, id, _ string, _ *http.Cookie) {
			mustExec(t, pool, "delete from sessions where id = $1", id)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mustExec(t, pool, "delete from passcode_attempts")
			mustExec(t, pool, "delete from identity_creation_buckets")
			token := tc.token
			if token == "" {
				fac, _, id := setupSession(t, srv, "Dead Link "+tc.name)
				_, minted := mintLink(t, srv, id, fac)
				token = minted["token"].(string)
				if resp, body := preview(t, srv, token); resp.StatusCode != http.StatusOK {
					t.Fatalf("control: preview of the live link = %d %s", resp.StatusCode, body)
				}
				tc.kill(t, id, minted["id"].(string), fac)
			}

			resp, body := preview(t, srv, token)
			if resp.StatusCode != http.StatusNotFound || !strings.Contains(body, "this link is not valid") {
				t.Fatalf("preview = %d %s, want the 404 refusal", resp.StatusCode, body)
			}
			if got := resp.Header.Get("Cache-Control"); got != "no-store" {
				t.Errorf("Cache-Control = %q, want no-store", got)
			}
			header := resp.Header.Clone()
			header.Del("Date")
			header.Del("X-Request-Id")
			if wantHeader == nil {
				wantBody, wantHeader = body, header
			}
			if body != wantBody || !reflect.DeepEqual(header, wantHeader) {
				t.Errorf("refusal differs:\n%v %q\nwant\n%v %q", header, body, wantHeader, wantBody)
			}
			// Every refusal keeps its charge, or a refund would tell them apart.
			var spent int
			if err := pool.QueryRow(context.Background(), "select coalesce(sum(attempts), 0) from passcode_attempts").Scan(&spent); err != nil {
				t.Fatal(err)
			}
			if spent != 1 {
				t.Errorf("a refused preview left %d guesses spent, want 1", spent)
			}
			if resp, _, _ := redeem(t, srv, token, "Gus"); resp.StatusCode != tc.redeem {
				t.Errorf("redeem = %d, want %d", resp.StatusCode, tc.redeem)
			}
		})
	}
}

// Preview and redeem draw on one budget: guesses at either door use up both.
func TestPreviewLinkSharesTheRedeemGuessingBudget(t *testing.T) {
	srv, pool := quotaServer(t, Limits{})
	fac, _, id := setupSession(t, srv, "Budget Space")
	_, minted := mintLink(t, srv, id, fac)
	live := minted["token"].(string)
	bogus, _ := store.NewToken()

	guessPreview := func() int { resp, _ := preview(t, srv, bogus); return resp.StatusCode }
	guessRedeem := func() int { resp, _, _ := redeem(t, srv, bogus, "Mallory"); return resp.StatusCode }
	for _, tc := range []struct {
		name  string
		guess func(i int) int
	}{
		{"previews alone", func(int) int { return guessPreview() }},
		{"redeems alone", func(int) int { return guessRedeem() }},
		{"alternating", func(i int) int {
			if i%2 == 0 {
				return guessPreview()
			}
			return guessRedeem()
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mustExec(t, pool, "delete from passcode_attempts")
			for i := range passcodeAttemptLimit {
				if got := tc.guess(i); got != http.StatusNotFound {
					t.Fatalf("guess %d = %d, want 404", i+1, got)
				}
			}
			// Even the live token is now refused at both doors.
			if resp, _ := preview(t, srv, live); resp.StatusCode != http.StatusTooManyRequests {
				t.Errorf("preview after the budget = %d, want 429", resp.StatusCode)
			}
			if resp, _, _ := redeem(t, srv, live, "Gus"); resp.StatusCode != http.StatusTooManyRequests {
				t.Errorf("redeem after the budget = %d, want 429", resp.StatusCode)
			}
		})
	}
}

func TestPreviewLinkSitsBehindTheCSRFGuards(t *testing.T) {
	srv := testServer(t)
	fac, _, id := setupSession(t, srv, "CSRF Space")
	_, minted := mintLink(t, srv, id, fac)
	for _, tc := range []struct {
		name, header, value string
		want                int
	}{
		{"another site", "Origin", "https://evil.test", http.StatusForbidden},
		{"a form post", "Content-Type", "text/plain", http.StatusUnsupportedMediaType},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := http.NewRequest("POST", srv.URL+"/api/links/preview", strings.NewReader(`{"token":"`+minted["token"].(string)+`"}`))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set(tc.header, tc.value)
			resp, err := srv.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			if body := readBody(t, resp); resp.StatusCode != tc.want || strings.Contains(body, "Sprint 12") {
				t.Errorf("preview = %d %s, want %d", resp.StatusCode, body, tc.want)
			}
		})
	}
}
