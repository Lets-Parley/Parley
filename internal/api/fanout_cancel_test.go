package api

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
)

const voteVersionUpdate = "update sessions set version = version + 1 where id = $1"

type voteFanoutTracer struct {
	barrierSQL string
	armed      atomic.Bool
	reached    chan struct{}
	faultSQL   string
	faults     atomic.Int32
}

func (tr *voteFanoutTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, query pgx.TraceQueryStartData) context.Context {
	if tr.faultSQL != "" && strings.Contains(query.SQL, tr.faultSQL) {
		for left := tr.faults.Load(); left > 0; left = tr.faults.Load() {
			if tr.faults.CompareAndSwap(left, left-1) {
				canceled, cancel := context.WithCancel(ctx)
				cancel()
				return canceled
			}
		}
	}
	if query.SQL == tr.barrierSQL && tr.armed.CompareAndSwap(true, false) {
		// Query End runs only after Postgres has answered. At COMMIT that
		// means another connection can already read the committed version.
		return context.WithValue(ctx, voteBarrierKey{}, tr)
	}
	return ctx
}

type voteBarrierKey struct{}

func (tr *voteFanoutTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	if data.Err == nil && ctx.Value(voteBarrierKey{}) == tr && data.CommandTag.String() != "" {
		close(tr.reached)
		<-ctx.Done()
	}
}

// Closing the vote request must leave both existing room sockets open. It
// must not change the transaction's outcome or either audience's projection.
func TestCanceledVoteFanout(t *testing.T) {
	for _, tc := range []struct {
		name       string
		barrierSQL string
		faultSQL   string
	}{
		{name: "before commit", barrierSQL: voteVersionUpdate},
		{name: "after commit", barrierSQL: "commit"},
		{name: "origin read fails twice", barrierSQL: "commit", faultSQL: " from sessions where id = $1"},
		{name: "notification fails twice", barrierSQL: "commit", faultSQL: "select pg_notify"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testCanceledVoteFanout(t, tc.barrierSQL, tc.faultSQL)
		})
	}
}

func testCanceledVoteFanout(t *testing.T, barrierSQL, faultSQL string) {
	t.Helper()
	tracer := &voteFanoutTracer{barrierSQL: barrierSQL, reached: make(chan struct{}), faultSQL: faultSQL}
	a := testServerWith(t, tracedTestPool(t, tracer), Options{AllowedOrigin: testOrigin})
	b := secondInstance(t)
	pool := testDBPool(t)
	waitReady(t, a, true, 5*time.Second)
	waitReady(t, b, true, 5*time.Second)

	fac, _, id := setupSession(t, a, "Canceled Vote")
	_, minted := mintLink(t, a, id, fac)
	resp, _, guest := redeem(t, a, minted["token"].(string), "Gus")
	if resp.StatusCode != http.StatusCreated || guest == nil {
		t.Fatalf("redeem guest: got %d, want 201 and a session", resp.StatusCode)
	}
	story := addStory(t, a, id, "Canceled Vote Story", fac)
	selectStory(t, a, id, story, fac)
	_, base := doJSON(t, a, http.MethodGet, "/api/sessions/"+id, "", fac)
	version := int64(base["version"].(float64))

	memberWS, _, err := dialWS(t, a, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer memberWS.Close()
	consumePresenceFrames(t, memberWS)

	guestWS, _, err := dialWS(t, b, id, guest, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer guestWS.Close()
	consumePresenceFrames(t, guestWS)
	if env, ok := readEnvelope(t, memberWS, 5*time.Second); !ok || len(env["presence"].([]any)) != 2 {
		t.Fatalf("member did not see the guest's attach before voting: %v", env)
	}

	assertDB := func(wantVersion int64, wantVotes int) {
		t.Helper()
		var gotVersion int64
		var votes int
		err := pool.QueryRow(t.Context(), `select version,
			(select count(*) from votes where story_id = $2) from sessions where id = $1`, id, story).Scan(&gotVersion, &votes)
		if err != nil || gotVersion != wantVersion || votes != wantVotes {
			t.Fatalf("database version=%d votes=%d err=%v, want version=%d votes=%d", gotVersion, votes, err, wantVersion, wantVotes)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.URL+"/api/sessions/"+id+"/actions/vote",
		strings.NewReader(fmt.Sprintf(`{"storyId":%q,"value":"5"}`, story)))
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(fac)
	req.Header.Set("Content-Type", "application/json")
	tracer.armed.Store(true)
	finished := make(chan error, 1)
	go func() {
		resp, err := a.Client().Do(req)
		if resp != nil {
			resp.Body.Close()
		}
		finished <- err
	}()
	select {
	case <-tracer.reached:
	case err := <-finished:
		t.Fatalf("vote finished before the database barrier: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("vote never reached the database barrier")
	}
	committed := barrierSQL == "commit"
	if committed {
		assertDB(version+1, 1)
	} else {
		assertDB(version, 0)
	}
	if faultSQL != "" {
		tracer.faults.Store(2)
	}
	cancel()

	sockets := []struct {
		name  string
		ws    *websocket.Conn
		guest bool
	}{
		{name: "member on origin", ws: memberWS},
		{name: "guest on peer", ws: guestWS, guest: true},
	}
	if !committed {
		// Ping and presence can arrive without changing the room. Give
		// each socket the full observation window without serial reads.
		var checked sync.WaitGroup
		for _, socket := range sockets {
			checked.Go(func() {
				if err := socket.ws.SetReadDeadline(time.Now().Add(400 * time.Millisecond)); err != nil {
					t.Errorf("%s: setting read deadline: %v", socket.name, err)
					return
				}
				for {
					var env map[string]any
					if err := socket.ws.ReadJSON(&env); err != nil {
						var timeout net.Error
						if !errors.As(err, &timeout) || !timeout.Timeout() {
							t.Errorf("%s: reading after pre-commit cancellation: %v", socket.name, err)
						}
						return
					}
					if env["version"] != float64(version) || currentStory(env, story)["votes"] != nil {
						t.Errorf("rolled-back vote reached %s: %v", socket.name, env)
						return
					}
				}
			})
		}
		checked.Wait()
		assertDB(version, 0)
		return
	}

	deadline := time.Now().Add(5 * time.Second)
	for _, socket := range sockets {
		for {
			env, ok := readEnvelope(t, socket.ws, time.Until(deadline))
			if !ok {
				t.Errorf("%s never received version %d", socket.name, version+1)
				break
			}
			if env["version"] == float64(version) {
				continue
			}
			if env["version"] != float64(version+1) || env["revealed"] != false || currentStory(env, story)["votes"] != nil {
				t.Fatalf("%s got wrong version or hidden vote data: %v", socket.name, env)
			}
			slug, _ := env["spaceSlug"].(string)
			if (slug == "") != socket.guest {
				t.Fatalf("%s got the wrong audience projection: spaceSlug=%q", socket.name, slug)
			}
			break
		}
	}
	if tracer.faults.Load() != 0 {
		t.Errorf("did not exercise both injected failures")
	}
}
