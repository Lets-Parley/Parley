package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
)

// secondInstance stands up another Router against the SAME database, the way a
// second pod would. testPool drops the schema, so it must not be used here —
// testDBPool connects to the migrated database the first instance left behind.
func secondInstance(t *testing.T) *httptest.Server {
	t.Helper()
	return testServerWith(t, testDBPool(t), Options{AllowedOrigin: testOrigin})
}

// consumePresenceFrames reads the frames a fresh connection always produces —
// the initial state, then the one debounced presence broadcast that attaching
// schedules — and proves they arrived BEFORE any mutation.
//
// Waiting this out with a sleep does not work, and the failure is silent rather
// than flaky. BuildEnvelope re-reads the whole session row, so a presence frame
// that lands after a mutation carries the mutation too, and the test then passes
// with fanout entirely disabled. A sleep only has to lose the race once — on a
// loaded runner, or if presenceDebounce is ever raised — for that to come back.
//
// So this reads rather than waits: each frame must show endedAt == nil, which
// can only be true before the session is closed. If a frame is missing the read
// blocks until its deadline and the test fails loudly instead of passing for
// the wrong reason.
func consumePresenceFrames(t *testing.T, ws *websocket.Conn) {
	t.Helper()
	for i, what := range []string{"initial state", "presence broadcast"} {
		env, ok := readEnvelope(t, ws, 10*time.Second)
		if !ok {
			t.Fatalf("never received the %s frame (frame %d)", what, i+1)
		}
		if env["endedAt"] != nil {
			t.Fatalf("the %s frame already reflects the mutation; the test cannot tell fanout from a late presence broadcast", what)
		}
	}
}

// awaitEnded reads frames until one shows the session closed, and reports how
// many closed-state frames arrived in total. Frames from the presence broadcast
// carry endedAt == nil and are skipped, so no read ever has to time out before
// the interesting one arrives.
func awaitEnded(t *testing.T, ws *websocket.Conn, within time.Duration) int {
	t.Helper()
	deadline := time.Now().Add(within)
	seen := 0
	for time.Now().Before(deadline) {
		env, ok := readEnvelope(t, ws, time.Until(deadline))
		if !ok {
			break
		}
		if env["endedAt"] != nil {
			seen++
		}
	}
	return seen
}

// The whole point of the HA work: a mutation on one replica has to reach a
// client holding a WebSocket on a different replica. Each process has its own
// in-process hub, so nothing but the database connects them.
//
// This also pins two properties that make multi-replica possible at all: the
// session cookie is a DB-backed token, so it authenticates against an instance
// that never issued it; and BuildEnvelope re-reads from Postgres, so the second
// instance can build the frame without being told its contents.
func TestFanoutReachesAClientOnAnotherReplica(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)

	fac, member, id := setupSession(t, srvA, "Fanout Space")

	// The member's socket lives on B. Nothing it does will touch A's hub.
	wsB, _, err := dialWS(t, srvB, id, member, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer wsB.Close()
	consumePresenceFrames(t, wsB)

	// The facilitator mutates through A.
	if resp, _ := doJSON(t, srvA, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close session on A: %d", resp.StatusCode)
	}

	if awaitEnded(t, wsB, 5*time.Second) == 0 {
		t.Fatal("a mutation on instance A never reached the client connected to instance B")
	}
}

// The instance that handled the mutation broadcasts locally and then hears its
// own notification. It must not send the same state twice.
func TestFanoutDoesNotDuplicateOnTheOriginatingReplica(t *testing.T) {
	srvA := testServer(t)
	_ = secondInstance(t)

	fac, _, id := setupSession(t, srvA, "Duplicate Space")

	wsA, _, err := dialWS(t, srvA, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer wsA.Close()
	consumePresenceFrames(t, wsA)

	if resp, _ := doJSON(t, srvA, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close: %d", resp.StatusCode)
	}

	switch n := awaitEnded(t, wsA, 3*time.Second); {
	case n == 0:
		t.Fatal("the originating replica sent nothing")
	case n > 1:
		t.Fatalf("the originating replica sent the closed state %d times — it broadcasts locally and then again on its own notification", n)
	}
}

// The listener is the single point of failure for cross-replica delivery, and
// it fails silently: the pool stays healthy, the replica keeps serving, and
// clients simply stop hearing about anything that happens elsewhere. A database
// failover drops it, so it has to come back on its own — and /readyz has to say
// so while it is gone.
func TestListenerRecoversAfterItsConnectionIsKilled(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)
	pool := testDBPool(t)

	fac, member, id := setupSession(t, srvA, "Recovery Space")

	// B must be listening before we can meaningfully kill its listener.
	waitReady(t, srvB, true, 10*time.Second)

	// Kill every LISTEN backend. This is what a failover looks like from the
	// application's side.
	// Scoped to this database AND this user on purpose. pg_stat_activity is
	// cluster-wide, so an unscoped kill reaches backends belonging to every
	// other database on the server — someone running this suite against a
	// shared Postgres would take out an unrelated application's listeners.
	if _, err := pool.Exec(context.Background(),
		`select pg_terminate_backend(pid) from pg_stat_activity
		 where query like 'listen %'
		   and datname = current_database()
		   and usename = current_user
		   and pid <> pg_backend_pid()`); err != nil {
		t.Fatal(err)
	}

	// /readyz has to go unhealthy while the listener is down. This is the whole
	// reason the probe was touched, and without asserting it the health check
	// could be hardcoded to "ready" and every test here would still pass.
	waitReady(t, srvB, false, 10*time.Second)

	// It must come back without anyone restarting the process...
	waitReady(t, srvB, true, 30*time.Second)

	// ...and still deliver, which is the part a health check cannot prove.
	wsB, _, err := dialWS(t, srvB, id, member, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer wsB.Close()
	consumePresenceFrames(t, wsB)

	if resp, _ := doJSON(t, srvA, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close on A: %d", resp.StatusCode)
	}
	if awaitEnded(t, wsB, 10*time.Second) == 0 {
		t.Fatal("fanout did not resume after the listener reconnected")
	}
}

// waitReady polls /readyz until it reports what the caller expects.
func waitReady(t *testing.T, srv *httptest.Server, want bool, within time.Duration) {
	t.Helper()
	deadline := time.Now().Add(within)
	var last int
	for time.Now().Before(deadline) {
		resp, err := srv.Client().Get(srv.URL + "/readyz")
		if err == nil {
			last = resp.StatusCode
			resp.Body.Close()
			if (last == http.StatusOK) == want {
				return
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatalf("/readyz never reported ready=%v within %s (last status %d)", want, within, last)
}

type holdListenerReconnect struct {
	pid       atomic.Uint32
	pause     atomic.Bool
	trying    chan struct{}
	resume    chan struct{}
	reconnect sync.Once
}

func (tr *holdListenerReconnect) TraceQueryStart(ctx context.Context, conn *pgx.Conn, query pgx.TraceQueryStartData) context.Context {
	if query.SQL != "listen "+notifyChannel {
		return ctx
	}
	tr.pid.Store(conn.PgConn().PID())
	if tr.pause.Load() {
		tr.reconnect.Do(func() { close(tr.trying) })
		select {
		case <-ctx.Done():
		case <-tr.resume:
		}
	}
	return ctx
}

func (*holdListenerReconnect) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// Postgres drops notifications sent between subscriptions. A socket already
// held by the peer must pick up the missed mutation without another write.
func TestListenerResyncsMutationCommittedDuringReconnect(t *testing.T) {
	tr := &holdListenerReconnect{trying: make(chan struct{}), resume: make(chan struct{})}
	poolA, poolB := testPool(t), tracedTestPool(t, tr)
	a := testServerWith(t, poolA, Options{AllowedOrigin: testOrigin})
	b := testServerWith(t, poolB, Options{AllowedOrigin: testOrigin})
	waitReady(t, a, true, 5*time.Second)
	waitReady(t, b, true, 5*time.Second)
	fac, member, room := setupSession(t, a, "Listener Gap")
	ws, _, err := dialWS(t, b, room, member, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)

	tr.pause.Store(true)
	var resume sync.Once
	unblock := func() { resume.Do(func() { close(tr.resume) }) }
	defer unblock()
	var killed bool
	err = poolA.QueryRow(t.Context(), `select pg_terminate_backend(pid)
		from pg_stat_activity
		where pid = $1 and datname = current_database() and usename = current_user
		and query like 'listen %'`, int32(tr.pid.Load())).Scan(&killed)
	if err != nil || !killed {
		t.Fatalf("terminate peer listener: killed=%v err=%v", killed, err)
	}
	select {
	case <-tr.trying:
	case <-time.After(5 * time.Second):
		t.Fatal("the peer listener did not try to reconnect")
	}
	waitReady(t, b, false, 5*time.Second)
	if resp, _ := doJSON(t, a, http.MethodDelete, "/api/sessions/"+room, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close during peer listener outage: %d", resp.StatusCode)
	}
	unblock()

	deadline := time.Now().Add(5 * time.Second)
	for {
		env, ok := readEnvelope(t, ws, time.Until(deadline))
		if !ok {
			t.Fatal("the socket missed the state committed during its listener outage")
		}
		if env["endedAt"] != nil {
			return
		}
	}
}
