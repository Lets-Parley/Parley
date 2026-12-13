package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/plugin/plugintest"
)

type slowPluginStateTracer struct {
	enabled     atomic.Bool
	notifyFault atomic.Bool
	started     chan struct{}
	peerSaw     chan struct{}
	once        sync.Once
}

func (tr *slowPluginStateTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, query pgx.TraceQueryStartData) context.Context {
	if !tr.enabled.Load() {
		return ctx
	}
	if query.SQL == "select pg_notify($1, $2)" && query.Args[0] == notifyChannel && tr.notifyFault.CompareAndSwap(false, true) {
		failed, cancel := context.WithCancel(ctx)
		cancel()
		return failed
	}
	if query.SQL != "select value from plugin_kv where install_id = $1 and key = $2" {
		return ctx
	}
	timer := time.NewTimer(1250 * time.Millisecond)
	defer timer.Stop()
	tr.once.Do(func() { close(tr.started) })
	// Keep the origin's real WASM callback in its KV host call until the
	// peer delivers after a notification retry. The retry must run while
	// this callback is still using its two-second guest call budget.
	select {
	case <-tr.peerSaw:
	case <-ctx.Done():
		return ctx
	}
	select {
	case <-timer.C:
	case <-ctx.Done():
	}
	return ctx
}

func (*slowPluginStateTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestCommittedPluginRoomDeliveryKeepsTheStateCallbackBudget(t *testing.T) {
	tracer := &slowPluginStateTracer{started: make(chan struct{}), peerSaw: make(chan struct{})}
	poolA, poolB := tracedTestPool(t, tracer), testDBPool(t)
	name := newPluginName(t)
	kind := "slowstate" + randomKindSuffix(t)
	bundles := memBundles{name + "@1.0.0": plugintest.Counter()}
	pluginsA, pluginsB := &plugin.Store{Pool: poolA}, &plugin.Store{Pool: poolB}
	in, err := pluginsA.Install(t.Context(), plugin.InstallRequest{
		OrgID: defaultOrg(t, poolA), Name: name, Version: "1.0.0", QuotaBytes: 1 << 20,
		Grants: []plugin.Grant{{Capability: plugin.CapabilityKV}},
		Kinds:  []plugin.KindDef{{Kind: kind, Display: "Slow state"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := pluginsA.Put(t.Context(), in.ID, plugintest.CounterKey, plugintest.CounterSeed); err != nil {
		t.Fatal(err)
	}
	hostA, hostB := plugin.NewHost(pluginsA, plugin.HostConfig{}), plugin.NewHost(pluginsB, plugin.HostConfig{})
	hostA.Bundles, hostB.Bundles = bundles, bundles
	a := testServerWith(t, poolA, Options{AllowedOrigin: testOrigin, Plugins: pluginsA, PluginHost: hostA})
	b := testServerWith(t, poolB, Options{AllowedOrigin: testOrigin, Plugins: pluginsB, PluginHost: hostB})
	waitReady(t, a, true, 5*time.Second)
	waitReady(t, b, true, 5*time.Second)
	fac := signup(t, a, "Fay")
	_, space := createSpace(t, a, "Slow Plugin State", fac)
	resp, data := createSession(t, a, space["slug"].(string), kind, "Slow Plugin Room", fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create room: %d %v", resp.StatusCode, data)
	}
	id := data["id"].(string)
	origin, _, err := dialWS(t, a, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer origin.Close()
	consumePresenceFrames(t, origin)
	peer, _, err := dialWS(t, b, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	consumePresenceFrames(t, peer)
	if _, ok := readEnvelope(t, origin, 5*time.Second); !ok {
		t.Fatal("the origin did not drain the peer's presence frame")
	}

	tracer.enabled.Store(true)
	var release sync.Once
	defer release.Do(func() { close(tracer.peerSaw) })
	response := make(chan error, 1)
	go func() {
		_, err := doJSONStatus(t, a, http.MethodDelete, "/api/sessions/"+id, "", fac)
		response <- err
	}()
	select {
	case <-tracer.started:
	case <-time.After(5 * time.Second):
		t.Fatal("the origin did not run the guest's state callback")
	}
	deadline := time.Now().Add(5 * time.Second)
	expectClosedFrame := func(ws *websocket.Conn, who string) {
		t.Helper()
		for {
			env, ok := readEnvelope(t, ws, time.Until(deadline))
			if !ok {
				t.Fatalf("%s missed the committed closed state", who)
			}
			if env["endedAt"] != nil {
				if state, ok := env["state"].(map[string]any); !ok || state["ok"] != true {
					t.Fatalf("%s got an invalid guest snapshot: %v", who, env["state"])
				}
				return
			}
		}
	}
	expectClosedFrame(peer, "peer")
	if !tracer.notifyFault.Load() {
		t.Fatal("the initial peer notification fault was not exercised")
	}
	release.Do(func() { close(tracer.peerSaw) })
	expectClosedFrame(origin, "origin")
	select {
	case err := <-response:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the close request did not finish")
	}
}

func TestRoomRetryExhaustionKeepsANewerFailure(t *testing.T) {
	const room = "room"
	now := time.Now()
	a := &app{deliveryCtx: t.Context()}
	retries := &a.deliveryRetries[roomSnapshot]
	retries.sequence = 1
	retries.pending = map[string]roomRetry{
		room: {revision: 1, attempts: roomRetryLimit - 1, due: now},
	}
	_, lastAttempt := retries.startNext(now)
	// A new send fails while the final retry for the older state is still
	// in flight. Its failure cannot count against the new revision.
	a.queueRoomRetry(room, roomSnapshot)
	retries.reschedule(room, lastAttempt)
	newer, exists := retries.pending[room]
	if !exists || newer.revision <= lastAttempt.revision || newer.attempts != 0 {
		t.Fatalf("the last retry retired or charged a newer failure: %+v", newer)
	}
	for i := 0; i < roomRetryLimit; i++ {
		retryRoom, retry := retries.startNext(time.Now().Add(time.Second))
		if retryRoom != room || retry.revision != newer.revision {
			t.Fatalf("newer delivery lost after %d failures: %+v", i, retry)
		}
		retries.reschedule(room, retry)
	}
	if len(retries.pending) != 0 {
		t.Fatal("an unchanged failing revision kept retrying after its budget")
	}
}

func TestRoomRetrySaturationKeepsTheOtherPathAvailable(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	a := &app{deliveryCtx: ctx}
	for path := range a.deliveryRetries {
		a.deliveryRetries[path].pending = make(map[string]roomRetry)
	}
	for room := range roomRetryCapacity + 1 {
		a.queueRoomRetry(strconv.Itoa(room), roomSnapshot)
	}
	a.queueRoomRetry("peer room", roomNotify)
	if len(a.deliveryRetries[roomSnapshot].pending) != roomRetryCapacity ||
		len(a.deliveryRetries[roomNotify].pending) != 1 {
		t.Fatal("local retry saturation consumed the peer path's capacity")
	}

	cancel()
	for _, path := range []roomDeliveryPath{roomSnapshot, roomNotify} {
		a.runRoomRetries(ctx, path)
		a.queueRoomRetry("after shutdown", path)
		if len(a.deliveryRetries[path].pending) != 0 {
			t.Fatalf("%s retained pending delivery after shutdown", path.label())
		}
	}
}

type shutdownRoomRetryTracer struct {
	enabled  atomic.Bool
	count    atomic.Int32
	started  chan struct{}
	finished chan error
}

func (tr *shutdownRoomRetryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, query pgx.TraceQueryStartData) context.Context {
	if !tr.enabled.Load() || query.SQL != "select pg_notify($1, $2)" || query.Args[0] != notifyChannel {
		return ctx
	}
	switch tr.count.Add(1) {
	case 1:
		failed, cancel := context.WithCancel(ctx)
		cancel()
		return failed
	case 2:
		close(tr.started)
		<-ctx.Done()
		tr.finished <- ctx.Err()
	}
	return ctx
}

func (*shutdownRoomRetryTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestHandlerShutdownCancelsActiveRoomRetry(t *testing.T) {
	tr := &shutdownRoomRetryTracer{started: make(chan struct{}), finished: make(chan error, 1)}
	handler := Router(tracedTestPool(t, tr), Options{AllowedOrigin: testOrigin})
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	t.Cleanup(handler.Shutdown)
	waitReady(t, srv, true, 5*time.Second)
	fac, _, id := setupSession(t, srv, "Shutdown Retry")

	tr.enabled.Store(true)
	resp, _ := doJSON(t, srv, http.MethodDelete, "/api/sessions/"+id, "", fac)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close room: %d", resp.StatusCode)
	}
	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("notification retry did not start")
	}

	shutdown := make(chan struct{})
	go func() { handler.Shutdown(); close(shutdown) }()
	select {
	case <-shutdown:
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown did not finish with a notification retry active")
	}
	select {
	case err := <-tr.finished:
		if err != context.Canceled {
			t.Fatalf("active retry ended with %v instead of service cancellation", err)
		}
	default:
		t.Fatal("shutdown did not wait for the canceled retry")
	}
	if count := tr.count.Load(); count != 2 {
		t.Fatalf("expected one initial notification and one retry, got %d attempts", count)
	}
}

func TestRoomRetrySupersessionLetsAnotherRoomGoFirst(t *testing.T) {
	for _, outcome := range []string{"failed", "succeeded"} {
		t.Run(outcome, func(t *testing.T) {
			const busy, waiting = "busy room", "waiting room"
			now := time.Unix(1000, 0)
			a := &app{deliveryCtx: t.Context()}
			retries := &a.deliveryRetries[roomSnapshot]
			retries.sequence = 2
			retries.pending = map[string]roomRetry{
				busy:    {revision: 1, due: now.Add(-2 * time.Second)},
				waiting: {revision: 2, due: now.Add(-time.Second)},
			}
			first, inFlight := retries.startNext(now)
			if first != busy {
				t.Fatalf("first attempt = %q, want oldest due room %q", first, busy)
			}
			// A direct delivery fails for the busy room while the worker
			// is still handling that room's older retry.
			a.queueRoomRetry(busy, roomSnapshot)
			if outcome == "succeeded" {
				a.completeRoomRetry(busy, roomSnapshot, inFlight)
			} else {
				retries.reschedule(busy, inFlight)
			}

			nextTime := now.Add(roomRetryInterval)
			next, other := retries.startNext(nextTime)
			if next != waiting {
				t.Fatalf("next attempt = %q, want waiting room %q before the busy room", next, waiting)
			}
			a.completeRoomRetry(waiting, roomSnapshot, other)
			last, newer := retries.startNext(nextTime)
			if last != busy || newer.revision <= inFlight.revision || newer.attempts != 0 {
				t.Fatalf("superseding failure lost a fresh retry: room=%q retry=%+v", last, newer)
			}
		})
	}
}

func TestRoomRetryLetsAnotherRoomProceedWhileSnapshotGateIsHeld(t *testing.T) {
	pool := testPool(t)
	host := plugin.NewHost(&plugin.Store{Pool: pool}, plugin.HostConfig{})
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin, PluginHost: host})
	waitReady(t, srv, true, 5*time.Second)
	a := host.Sessions.(*pluginSessions).app

	connect := func(name string) (string, *websocket.Conn, float64) {
		t.Helper()
		fac, _, id := setupSession(t, srv, name)
		ws, _, err := dialWS(t, srv, id, fac, testOrigin)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.Close() })
		consumePresenceFrames(t, ws)
		// Commit a version without fan-out, modelling an initial snapshot
		// delivery that failed after the mutation committed.
		var version int64
		err = pool.QueryRow(t.Context(), "update sessions set version = version + 1 where id = $1 returning version", id).Scan(&version)
		if err != nil {
			t.Fatal(err)
		}
		return id, ws, float64(version)
	}
	busy, busyWS, busyVersion := connect("Busy Retry Room")
	quiet, quietWS, quietVersion := connect("Quiet Retry Room")

	// Model a concurrent broadcast holding the busy room's gate across its
	// snapshot build. Hold it until the quiet room's client sees the repair.
	cast := a.casts.enter(busy)
	cast.gate <- struct{}{}
	releaseGate := sync.OnceFunc(func() {
		<-cast.gate
		a.casts.leave(busy, cast)
	})
	defer releaseGate()

	retries := &a.deliveryRetries[roomSnapshot]
	now := time.Now()
	retries.mu.Lock()
	retries.sequence += 2
	busyRetry := roomRetry{revision: retries.sequence - 1, due: now.Add(-2 * roomRetryInterval)}
	retries.pending[busy] = busyRetry
	retries.pending[quiet] = roomRetry{revision: retries.sequence, due: now.Add(-roomRetryInterval)}
	retries.mu.Unlock()

	awaitVersion := func(ws *websocket.Conn, label string, version float64) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			env, ok := readEnvelope(t, ws, time.Until(deadline))
			if !ok {
				t.Fatalf("%s socket did not receive committed version %.0f", label, version)
			}
			if env["version"] == version {
				return
			}
		}
	}
	awaitVersion(quietWS, "quiet room while busy gate is held", quietVersion)
	t.Logf("quiet room repaired while busy gate was held after %s", time.Since(now).Round(time.Millisecond))

	retries.mu.Lock()
	stillPending := retries.pending[busy]
	retries.mu.Unlock()
	if stillPending.revision != busyRetry.revision || stillPending.attempts != 0 {
		t.Fatalf("contending for the busy gate spent or replaced the retry: %+v", stillPending)
	}
	releaseGate()
	released := time.Now()
	awaitVersion(busyWS, "busy room after gate release", busyVersion)
	t.Logf("busy room repaired after gate release in %s", time.Since(released).Round(time.Millisecond))
}
