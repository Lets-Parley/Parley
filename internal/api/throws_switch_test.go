package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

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

// staleSwitch calls the switch handler as fac with the session as it was
// before change ran: the middleware's snapshot outlived a committed write.
func staleSwitch(t *testing.T, name string, change func(srv *httptest.Server, id string, fac, member *http.Cookie)) (int, string, bool) {
	t.Helper()
	srv := testServer(t)
	pool := testDBPool(t)
	fac, member, id := setupSession(t, srv, name)
	ctx := context.Background()
	stale, err := (&store.Sessions{Pool: pool}).ByID(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	change(srv, id, fac, member)
	a := &app{pool: pool, sessions: &store.Sessions{Pool: pool}, hub: hub.New()}
	rctx := context.WithValue(principal.With(ctx, Principal{UserID: userID(t, srv, fac)}), sessionKey{}, stale)
	req := httptest.NewRequest("PUT", "/", strings.NewReader(`{"enabled":false}`)).WithContext(rctx)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	a.handleThrowsEnabled(rec, req)
	var on bool
	if err := pool.QueryRow(ctx, "select throws_enabled from sessions where id = $1", id).Scan(&on); err != nil {
		t.Fatal(err)
	}
	return rec.Code, rec.Body.String(), on
}

func TestTheThrowsSwitchIsRefusedAfterATransferCommits(t *testing.T) {
	code, body, on := staleSwitch(t, "Throws Transfer Space", func(srv *httptest.Server, id string, fac, member *http.Cookie) {
		if c, _, b := throwReq(t, srv, "POST", "/api/sessions/"+id+"/facilitator", `{"userId":"`+userID(t, srv, member)+`"}`, fac); c != http.StatusNoContent && c != http.StatusOK {
			t.Fatalf("transfer = %d %s", c, b)
		}
	})
	if code != http.StatusForbidden || !on {
		t.Fatalf("former facilitator's switch = %d %s (on=%v), want 403 and still on", code, body, on)
	}
}

func TestTheThrowsSwitchIsRefusedAfterACloseCommits(t *testing.T) {
	code, body, on := staleSwitch(t, "Throws Close Space", func(srv *httptest.Server, id string, fac, _ *http.Cookie) {
		if c, _, b := throwReq(t, srv, "DELETE", "/api/sessions/"+id, ``, fac); c != http.StatusNoContent {
			t.Fatalf("close = %d %s", c, b)
		}
	})
	if code != http.StatusConflict || !on {
		t.Fatalf("switch after close = %d %s (on=%v), want 409 and still on", code, body, on)
	}
}

// A throw racing an uncommitted switch-off must wait for it, then be refused,
// and publish nothing: no replica notice and no frame in the room.
func TestAThrowWaitsForAnInFlightSwitchOffAndIsRefused(t *testing.T) {
	srv := testServer(t)
	pool := testDBPool(t)
	fac, member, id := setupSession(t, srv, "Throws Lock Space")
	liveSeat(t, srv, id, member)
	facID := userID(t, srv, fac)
	witness, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer witness.Close()
	consumePresenceFrames(t, witness)
	ctx := context.Background()
	listener, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Release()
	if _, err := listener.Exec(ctx, "listen "+emoteChannel); err != nil {
		t.Fatal(err)
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "update sessions set throws_enabled = false where id = $1", id); err != nil {
		t.Fatal(err)
	}
	type result struct {
		code int
		body string
	}
	done := make(chan result, 1)
	go func() {
		code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member)
		done <- result{code, body}
	}()
	select {
	case r := <-done:
		t.Fatalf("throw returned %d %s while the switch-off was uncommitted; want it to wait", r.code, r.body)
	case <-time.After(700 * time.Millisecond):
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	r := <-done
	if r.code != http.StatusForbidden || !strings.Contains(r.body, "throws are off") {
		t.Fatalf("throw after the switch-off committed = %d %s, want 403", r.code, r.body)
	}
	wctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	if n, err := listener.Conn().WaitForNotification(wctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a refused throw was published to replicas: %v %v", n, err)
	}
	deadline := time.Now().Add(500 * time.Millisecond)
	for time.Now().Before(deadline) {
		frame, ok := readEnvelope(t, witness, time.Until(deadline))
		if !ok {
			break
		}
		if _, ok := frame["emote"]; ok {
			t.Fatalf("a refused throw reached the room: %v", frame)
		}
	}
}
