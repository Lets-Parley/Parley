package api

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/plugin"
)

type deleteDuringRetryTracer struct {
	room     string
	armed    atomic.Bool
	reads    atomic.Int32
	started  chan context.Context
	release  chan struct{}
	finished chan pgx.TraceQueryEndData
}

type deleteDuringRetryKey struct{}

func (tr *deleteDuringRetryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, query pgx.TraceQueryStartData) context.Context {
	if !tr.armed.Load() || !strings.HasSuffix(query.SQL, " from sessions where id = $1") ||
		len(query.Args) != 1 || query.Args[0] != tr.room {
		return ctx
	}
	switch tr.reads.Add(1) {
	case 1:
		// Fail the peer's first snapshot after the origin commits the vote.
		failed, cancel := context.WithCancel(ctx)
		cancel()
		return failed
	case 2:
		// The retry owns the room gate. Hold it before Postgres reads the row.
		tr.started <- ctx
		select {
		case <-tr.release:
			return context.WithValue(ctx, deleteDuringRetryKey{}, tr)
		case <-ctx.Done():
		}
	}
	return ctx
}

func (tr *deleteDuringRetryTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, done pgx.TraceQueryEndData) {
	if ctx.Value(deleteDuringRetryKey{}) == tr {
		tr.finished <- done
	}
}

func TestHardDeleteDuringPeerSnapshotRetryClosesBothSockets(t *testing.T) {
	tr := &deleteDuringRetryTracer{
		started:  make(chan context.Context, 1),
		release:  make(chan struct{}),
		finished: make(chan pgx.TraceQueryEndData, 1),
	}
	release := sync.OnceFunc(func() { close(tr.release) })
	defer release()

	peerPool := tracedTestPool(t, tr)
	origin := testServerWith(t, testDBPool(t), Options{AllowedOrigin: testOrigin})
	// Use the normal plugin-inclusive deadline so the barrier can span
	// another HTTP request on a slow race-detector runner.
	host := plugin.NewHost(&plugin.Store{Pool: peerPool}, plugin.HostConfig{})
	peer := testServerWith(t, peerPool, Options{AllowedOrigin: testOrigin, PluginHost: host})
	waitReady(t, origin, true, 5*time.Second)
	waitReady(t, peer, true, 5*time.Second)

	fac, _, room := setupSession(t, origin, "Delete During Retry")
	story := addStory(t, origin, room, "Synthetic story", fac)
	selectStory(t, origin, room, story, fac)
	_, base := doJSON(t, origin, http.MethodGet, "/api/sessions/"+room, "", fac)
	version := int64(base["version"].(float64))
	slug := base["spaceSlug"].(string)
	_, minted := mintLink(t, origin, room, fac)
	resp, _, guest := redeem(t, origin, minted["token"].(string), "Gus")
	if resp.StatusCode != http.StatusCreated || guest == nil {
		t.Fatalf("redeem guest: %d", resp.StatusCode)
	}

	memberWS, _, err := dialWS(t, origin, room, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer memberWS.Close()
	consumePresenceFrames(t, memberWS)
	guestWS, _, err := dialWS(t, peer, room, guest, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer guestWS.Close()
	consumePresenceFrames(t, guestWS)
	if env, ok := readEnvelope(t, memberWS, 5*time.Second); !ok || len(env["presence"].([]any)) != 2 {
		t.Fatalf("origin did not see guest attach: %v", env)
	}

	tr.room = room
	tr.armed.Store(true)
	if resp := vote(t, origin, room, story, "5", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("vote: %d", resp.StatusCode)
	}
	var retry context.Context
	select {
	case retry = <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("peer snapshot retry did not reach the read barrier")
	}

	path := "/api/orgs/default/spaces/" + slug + "/sessions/" + room
	if resp, body := doJSON(t, origin, http.MethodDelete, path, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("hard delete: %d %v", resp.StatusCode, body)
	}
	db := testDBPool(t)
	var exists bool
	if err := db.QueryRow(t.Context(), "select exists(select 1 from sessions where id = $1)", room).Scan(&exists); err != nil || exists {
		t.Fatalf("hard delete not committed: exists=%v err=%v", exists, err)
	}
	if err := retry.Err(); err != nil {
		t.Fatalf("peer retry ended before hard deletion committed: %v", err)
	}
	release()
	select {
	case result := <-tr.finished:
		if result.Err != nil || result.CommandTag.String() != "SELECT 0" {
			t.Fatalf("retry did not observe the deleted room: tag=%s err=%v", result.CommandTag, result.Err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("released peer retry did not read from Postgres")
	}

	if code := readWSCloseCode(t, memberWS, 3*time.Second); code != websocket.CloseGoingAway {
		t.Fatalf("origin close code: %d", code)
	}
	if err := guestWS.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	for {
		var env struct{ Version int64 }
		err := guestWS.ReadJSON(&env)
		if websocket.IsCloseError(err, websocket.CloseGoingAway) {
			return
		}
		if err != nil {
			t.Fatalf("peer guest did not get a going-away close: %v", err)
		}
		if env.Version != version {
			t.Fatalf("peer guest saw version %d after the retry resumed for deleted room at baseline %d", env.Version, version)
		}
	}
}
