package api

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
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
	if err := pool.QueryRow(ctx, "select throws_enabled from sessions where id = $1", id).Scan(&on); err != nil && !errors.Is(err, pgx.ErrNoRows) {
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

// raceThrow holds hold's uncommitted write on the session row, starts a
// throw, waits until the throw's backend is blocked by that transaction,
// commits, and checks the answer. A refused throw must publish nothing: no
// replica notice and no frame in the room.
func raceThrow(t *testing.T, name, hold string, wantCode int, wantBody string) {
	t.Helper()
	srv := testServer(t)
	pool := testDBPool(t)
	fac, member, id := setupSession(t, srv, name)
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
	var holder int
	if err := tx.QueryRow(ctx, "select pg_backend_pid()").Scan(&holder); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, hold, id); err != nil {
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
	for deadline := time.Now().Add(5 * time.Second); ; {
		select {
		case r := <-done:
			t.Fatalf("throw returned %d %s while the write was uncommitted; want it to wait", r.code, r.body)
		default:
		}
		var blocked bool
		if err := pool.QueryRow(ctx,
			"select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid)))", holder,
		).Scan(&blocked); err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the throw never blocked on the uncommitted write")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	r := <-done
	if r.code != wantCode || !strings.Contains(r.body, wantBody) {
		t.Fatalf("throw after the write committed = %d %s, want %d %s", r.code, r.body, wantCode, wantBody)
	}
	wctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	if n, err := listener.Conn().WaitForNotification(wctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a refused throw was published to replicas: %v %v", n, err)
	}
	witness.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	for {
		_, msg, err := witness.ReadMessage()
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return
		}
		if err != nil {
			t.Fatalf("the witness socket failed instead of timing out: %v", err)
		}
		if strings.Contains(string(msg), `"emote":{`) {
			t.Fatalf("a refused throw reached the room: %s", msg)
		}
	}
}

func TestAThrowWaitsForAnInFlightSwitchOffAndIsRefused(t *testing.T) {
	raceThrow(t, "Throws Lock Space", "update sessions set throws_enabled = false where id = $1", http.StatusForbidden, "throws are off")
}

func TestAThrowWaitsForAnInFlightCloseAndIsRefused(t *testing.T) {
	raceThrow(t, "Throws Close Race Space", "update sessions set ended_at = now() where id = $1", http.StatusConflict, "this session has ended")
}

func TestTheThrowsSwitchIsA404WhenTheRoomIsGoneUnderTheLock(t *testing.T) {
	code, body, _ := staleSwitch(t, "Throws Gone Space", func(_ *httptest.Server, id string, _, _ *http.Cookie) {
		if _, err := testDBPool(t).Exec(context.Background(), "delete from sessions where id = $1", id); err != nil {
			t.Fatal(err)
		}
	})
	if code != http.StatusNotFound {
		t.Fatalf("switch on a deleted room = %d %s, want 404", code, body)
	}
}

// A write that touches no row must not read as success, and must not publish.
// The trigger swallows the update for this one room only. Function and trigger
// are created in one statement batch, so a failed setup leaves nothing behind,
// and are dropped with IF EXISTS on cleanup, which runs even after a failure.
func TestTheThrowsSwitchIsNotSuccessOnAZeroRowUpdate(t *testing.T) {
	var listener *pgxpool.Conn
	code, body, on := staleSwitch(t, "Throws Zero Row Space", func(_ *httptest.Server, id string, _, _ *http.Cookie) {
		pool := testDBPool(t)
		ctx := context.Background()
		t.Cleanup(func() {
			if _, err := pool.Exec(ctx, "drop trigger if exists throws_swallow on sessions; drop function if exists throws_swallow()"); err != nil {
				t.Errorf("drop the zero-row trigger: %v", err)
			}
		})
		if _, err := pool.Exec(ctx, "create function throws_swallow() returns trigger language plpgsql as $$ begin if old.id = '"+id+"' then return null; end if; return new; end $$;"+
			"create trigger throws_swallow before update on sessions for each row execute function throws_swallow()"); err != nil {
			t.Fatal(err)
		}
		var err error
		if listener, err = pool.Acquire(ctx); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(listener.Release)
		if _, err := listener.Exec(ctx, "listen "+notifyChannel); err != nil {
			t.Fatal(err)
		}
	})
	if code != http.StatusInternalServerError || !on {
		t.Fatalf("zero-row switch = %d %s (on=%v), want 500 and still on", code, body, on)
	}
	wctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	if n, err := listener.Conn().WaitForNotification(wctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a failed switch was published to replicas: %v %v", n, err)
	}
}

// A self emote reads the switch under the same share lock as a throw: one
// racing a switch-off commit waits for it, is still accepted, and its frame
// carries the committed value.
func TestASelfEmoteWaitsForAnInFlightSwitchOffAndCarriesIt(t *testing.T) {
	srv := testServer(t)
	pool := testDBPool(t)
	fac, member, id := setupSession(t, srv, "Self Emote Lock Space")
	witness, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer witness.Close()
	consumePresenceFrames(t, witness)
	ctx := context.Background()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	var holder int
	if err := tx.QueryRow(ctx, "select pg_backend_pid()").Scan(&holder); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "update sessions set throws_enabled = false where id = $1", id); err != nil {
		t.Fatal(err)
	}
	done := make(chan int, 1)
	go func() {
		code, _, _ := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party"}`, member)
		done <- code
	}()
	for deadline := time.Now().Add(5 * time.Second); ; {
		select {
		case code := <-done:
			t.Fatalf("self emote returned %d while the switch-off was uncommitted; want it to wait", code)
		default:
		}
		var blocked bool
		if err := pool.QueryRow(ctx,
			"select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid)))", holder,
		).Scan(&blocked); err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the self emote never blocked on the uncommitted switch-off")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if code := <-done; code != http.StatusNoContent {
		t.Fatalf("self emote after the switch-off = %d, want 204", code)
	}
	if got := emoteFrame(t, witness)["throwsOn"]; got != false {
		t.Fatalf("self emote frame throwsOn = %v, want false (the committed switch)", got)
	}
}
