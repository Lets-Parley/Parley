package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/hub"
	"github.com/lets-parley/parley/internal/principal"
	"github.com/lets-parley/parley/internal/store"
)

// The emote route's flag is the middleware's snapshot. A throw whose snapshot
// predates a committed toggle must still be refused.
func TestNoThrowIsAcceptedAfterTheToggleCommits(t *testing.T) {
	srv := testServer(t)
	pool := testDBPool(t)
	fac, member, id := setupSession(t, srv, "Throws Race Space")
	liveSeat(t, srv, id, member)
	liveSeat(t, srv, id, fac)
	facID, memberID := userID(t, srv, fac), userID(t, srv, member)
	ctx := context.Background()
	stale, err := (&store.Sessions{Pool: pool}).ByID(ctx, id)
	if err != nil || !stale.ThrowsEnabled {
		t.Fatalf("snapshot = %v %v, want throws on", stale.ThrowsEnabled, err)
	}
	if code, _, body := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throws", `{"enabled":false}`, fac); code != http.StatusNoContent {
		t.Fatalf("switch off = %d %s", code, body)
	}
	a := &app{pool: pool, presence: &store.Presence{Pool: pool, Window: 2 * hub.PongDeadline}, hub: hub.New(), instanceID: "race"}
	rctx := context.WithValue(principal.With(ctx, Principal{UserID: memberID}), sessionKey{}, stale)
	req := httptest.NewRequest("POST", "/", strings.NewReader(`{"emote":"heart","to":"`+facID+`"}`)).WithContext(rctx)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	a.handleEmote(rec, req)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "throws are off") {
		t.Fatalf("stale-snapshot throw = %d %q, want 403 throws are off", rec.Code, rec.Body.String())
	}
}

func TestTheThrowsSwitchRefusesALinkGuestAsAGuest(t *testing.T) {
	srv := testServer(t)
	_, id, guest := mintAndRedeem(t, srv, "Throws Guest Space")
	code, _, body := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throws", `{"enabled":false}`, guest)
	if code != http.StatusForbidden || !strings.Contains(body, "a guest joining by link cannot do that") {
		t.Fatalf("guest switch = %d %s, want the link-guest 403", code, body)
	}
}

func TestTheThrowsSwitchIsA404OnSomeoneElsesRoom(t *testing.T) {
	srv := testServer(t)
	fac, _, _ := setupSession(t, srv, "Throws Home Space")
	_, _, foreign := setupSession(t, srv, "Throws Foreign Space")
	if code, _, body := throwReq(t, srv, "PUT", "/api/sessions/"+foreign+"/throws", `{"enabled":false}`, fac); code != http.StatusNotFound {
		t.Fatalf("foreign switch = %d %s, want 404", code, body)
	}
}

func TestTheThrowsSwitchIsRefusedInAnEndedRoom(t *testing.T) {
	srv := testServer(t)
	fac, _, id := setupSession(t, srv, "Throws Ended Space")
	if code, _, body := throwReq(t, srv, "DELETE", "/api/sessions/"+id, ``, fac); code != http.StatusNoContent {
		t.Fatalf("close = %d %s", code, body)
	}
	if code, _, body := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throws", `{"enabled":false}`, fac); code != http.StatusConflict {
		t.Fatalf("ended switch = %d %s, want 409", code, body)
	}
}

func TestTheThrowsSwitchRefusesACrossSiteRequest(t *testing.T) {
	srv := testServer(t)
	pool := testDBPool(t)
	fac, _, id := setupSession(t, srv, "Throws CSRF Space")
	req, _ := http.NewRequest("PUT", srv.URL+"/api/sessions/"+id+"/throws", strings.NewReader(`{"enabled":false}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	req.AddCookie(fac)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-site switch = %d, want 403", resp.StatusCode)
	}
	var on bool
	if err := pool.QueryRow(context.Background(), "select throws_enabled from sessions where id = $1", id).Scan(&on); err != nil || !on {
		t.Fatalf("throws_enabled = %v %v, want still on", on, err)
	}
}
