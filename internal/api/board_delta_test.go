package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/board"
	"github.com/lets-parley/parley/internal/hub"
	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

type boardFrame struct {
	Version       int64
	Title         string
	FacilitatorID string
	State         board.State
}

// deltaBoard is a board room with the server's app in reach.
type deltaBoard struct {
	*boardRoom
	app        *app
	fac, guest *http.Cookie
}

func newDeltaBoard(t *testing.T, name string) *deltaBoard {
	t.Helper()
	pool := testPool(t)
	host := plugin.NewHost(&plugin.Store{Pool: pool}, plugin.HostConfig{})
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin, WhiteboardEnabled: true, PluginHost: host})
	waitReady(t, srv, true, 5*time.Second)
	fac, id, guest := mintAndRedeemKind(t, srv, name, board.Name)
	return &deltaBoard{&boardRoom{t: t, pool: pool, srv: srv, id: id, batch: 900000}, host.Sessions.(*pluginSessions).app, fac, guest}
}

// join connects who and reads past the frames that joining causes.
func (r *deltaBoard) join(who *http.Cookie) *websocket.Conn {
	r.t.Helper()
	ws, _, err := dialWS(r.t, r.srv, r.id, who, testOrigin)
	if err != nil {
		r.t.Fatal(err)
	}
	r.t.Cleanup(func() { ws.Close() })
	consumePresenceFrames(r.t, ws)
	return ws
}

// next reads one frame, which must have what every payload keeps.
func (r *deltaBoard) next(ws *websocket.Conn) (raw []byte, f boardFrame) {
	r.t.Helper()
	ws.SetReadDeadline(time.Now().Add(10 * time.Second))
	_, raw, err := ws.ReadMessage()
	if err != nil {
		r.t.Fatal(err)
	}
	for _, key := range []string{`"endedAt":`, `"frozen":`, `"elements":[`} {
		if !bytes.Contains(raw, []byte(key)) {
			r.t.Fatalf("frame without %s: %s", key, raw)
		}
	}
	for _, key := range []string{"linkId", "link_id", "changedVersion", "deletedB", "deleted_by", "evicted"} {
		if bytes.Contains(raw, []byte(key)) {
			r.t.Fatalf("frame carries %s: %s", key, raw)
		}
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		r.t.Fatal(err)
	}
	return raw, f
}

// bump commits a change the room is not told about.
func (r *deltaBoard) bump(sql string) {
	r.t.Helper()
	if sql != "" {
		r.exec(sql)
	}
	r.exec("update sessions set version = version + 1 where id = $1")
}

// touch marks element n as changed by the version bump is about to make.
func touch(n int) string {
	return "update board_elements set changed_version = (select version + 1 from sessions where id = $1) where session_id = $1 and id = '" + boardID(n) + "'"
}

func (r *deltaBoard) broadcast(retry bool) {
	r.t.Helper()
	if got := r.app.broadcastLocal(r.t.Context(), r.id, retry); got != roomDeliverySent {
		r.t.Fatalf("broadcast = %v", got)
	}
}

// secondApp reaches the same sockets with delivery state of its own.
func (r *deltaBoard) secondApp() *app {
	return &app{pool: r.pool, kinds: r.app.kinds, presence: r.app.presence, sessions: r.app.sessions, hub: r.app.hub}
}

func (f boardFrame) ids() (changed []string) {
	for _, e := range f.State.Elements {
		changed = append(changed, e.ID)
	}
	return changed
}

// wantDelta checks a frame's base version, changed elements and removed ones.
func (r *deltaBoard) wantDelta(f boardFrame, from int64, changed, removed []string) {
	r.t.Helper()
	d := f.State.Delta
	if d == nil {
		r.t.Fatalf("version %d is a full snapshot, want a delta from %d", f.Version, from)
	}
	if d.FromVersion != from || !slices.Equal(f.ids(), changed) || !slices.Equal(d.Removed, removed) {
		r.t.Fatalf("delta from %d with %v, removed %v; want from %d with %v, removed %v",
			d.FromVersion, f.ids(), d.Removed, from, changed, removed)
	}
}

// boardClient follows the room by the documented rule.
type boardClient struct {
	version  int64
	title    string
	frozen   bool
	elements map[string]board.Element
}

func (r *deltaBoard) client(who *http.Cookie) *boardClient {
	r.t.Helper()
	_, out := doJSON(r.t, r.srv, "GET", "/api/sessions/"+r.id, "", who)
	raw, _ := json.Marshal(out)
	var f boardFrame
	if err := json.Unmarshal(raw, &f); err != nil {
		r.t.Fatal(err)
	}
	c := &boardClient{}
	c.apply(r.t, f)
	return c
}

func (c *boardClient) apply(t *testing.T, f boardFrame) {
	t.Helper()
	if d := f.State.Delta; d == nil {
		if f.Version < c.version {
			return
		}
		c.elements = map[string]board.Element{}
	} else if d.FromVersion > c.version {
		t.Fatalf("a gap: delta from %d at version %d", d.FromVersion, c.version)
	} else if f.Version <= c.version {
		return
	} else {
		for _, id := range d.Removed {
			delete(c.elements, id)
		}
	}
	for _, e := range f.State.Elements {
		c.elements[e.ID] = e
	}
	c.version, c.title, c.frozen = f.Version, f.Title, f.State.Frozen
}

// Both audiences follow the board from deltas alone and end where a fresh read
// is, the guest with the same redaction.
func TestBoardDeltas(t *testing.T) {
	r := newDeltaBoard(t, "Board delta")
	mal := signup(t, r.srv, "Mal")
	var passcode string
	if err := r.pool.QueryRow(t.Context(), "select passcode from spaces where slug = 'board-delta'").Scan(&passcode); err != nil {
		t.Fatal(err)
	}
	joinSpace(t, r.srv, "board-delta", mal, passcode)
	member := r.join(r.fac)
	link := r.join(r.guest)
	r.next(member) // the guest joining
	facClient, guestClient := r.client(r.fac), r.client(r.guest)
	at := facClient.version

	step := func(changed, removed []string) (forMember, forGuest boardFrame) {
		t.Helper()
		raw, forMember := r.next(member)
		if len(removed) == 0 && !bytes.Contains(raw, []byte(`"removed":[]`)) {
			t.Fatalf("removed is not an empty list: %s", raw)
		}
		_, forGuest = r.next(link)
		r.wantDelta(forMember, at, changed, removed)
		r.wantDelta(forGuest, at, changed, removed)
		at = forMember.Version
		facClient.apply(t, forMember)
		guestClient.apply(t, forGuest)
		return forMember, forGuest
	}
	id := boardID
	r.apply(r.fac, 200, "", sectionOp(1), noteOp(2), noteOp(3), arrowOp(4, 2, 3))
	step([]string{id(1), id(2), id(3), id(4)}, nil)
	r.apply(r.guest, 200, "", op("move", 2, `,"x":9,"y":9`+parent(1)))
	step([]string{id(2)}, nil)

	// Mal never opened the room, so no guest is told who made this note.
	r.apply(mal, 200, "", noteOp(5))
	forMember, forGuest := step([]string{id(5)}, nil)
	if forMember.State.Elements[0].AuthorID == "" || forGuest.State.Elements[0].AuthorID != "" {
		t.Fatalf("authors: member %+v, guest %+v", forMember.State.Elements[0], forGuest.State.Elements[0])
	}

	r.send(r.fac, "freeze", "{}", 204, "")
	if f, _ := step(nil, nil); !f.State.Frozen {
		t.Fatal("the delta does not carry the freeze")
	}
	r.send(r.fac, "unfreeze", "{}", 204, "")
	step(nil, nil)

	// Deleting ungroups children and takes attached arrows along.
	r.apply(r.fac, 200, "", op("delete", 1, ``))
	step([]string{id(2)}, []string{id(1)})
	r.apply(r.fac, 200, "", op("delete", 3, ``))
	step(nil, []string{id(3), id(4)})
	r.apply(r.fac, 200, "", restoreOp(3, 2))
	step([]string{id(3), id(4)}, nil)

	for _, c := range []struct {
		name string
		got  *boardClient
		who  *http.Cookie
	}{{"member", facClient, r.fac}, {"guest", guestClient, r.guest}} {
		if fresh := r.client(c.who); !reflect.DeepEqual(c.got, fresh) {
			t.Errorf("the %s ended at %+v, a fresh read is %+v", c.name, c.got, fresh)
		}
	}
}

func TestBoardSendsFullSnapshots(t *testing.T) {
	r := newDeltaBoard(t, "Board full")
	ws := r.join(r.fac)
	r.apply(r.fac, 200, "", noteOp(1), noteOp(2))
	_, f := r.next(ws)
	one := touch(1)
	const guestID = "(select id from users where name = 'Gus')"
	for _, c := range []struct {
		name  string
		setup func()
		retry bool
		full  bool
	}{
		{"one change", func() { r.bump(one) }, false, false},
		{"no delivery state", func() {
			r.bump(one)
			r.app.casts.mu.Lock()
			clear(r.app.casts.delivered)
			r.app.casts.mu.Unlock()
		}, false, true},
		{"a retry", func() { r.bump(one) }, true, true},
		{"someone arrived", func() {
			r.bump("insert into session_presence (session_id, user_id, replica_id) values ($1, " + guestID + ", 'peer')")
		}, false, true},
		{"someone left", func() { r.bump("delete from session_presence where session_id = $1 and replica_id = 'peer'") }, false, true},
		{"a new facilitator", func() { r.bump("update sessions set facilitator_id = " + guestID + " where id = $1") }, false, true},
		{"the same version", func() {}, false, true},
		{"an eviction since", func() {
			r.bump("update boards set evicted_through = (select version + 1 from sessions where id = $1) where session_id = $1")
		}, false, true},
		{"an eviction before", func() { r.bump(one) }, false, false},
	} {
		last := f.Version
		c.setup()
		r.broadcast(c.retry)
		_, f = r.next(ws)
		if !c.full {
			r.wantDelta(f, last, []string{boardID(1)}, nil)
		} else if f.State.Delta != nil || len(f.State.Elements) != 2 {
			t.Fatalf("%s: got delta %+v with %d elements, want a full snapshot", c.name, f.State.Delta, len(f.State.Elements))
		}
		// Whatever was sent is what the next delta starts from.
		last = f.Version
		r.bump(one)
		r.broadcast(false)
		_, f = r.next(ws)
		r.wantDelta(f, last, []string{boardID(1)}, nil)
	}
}

// Real evictions: a tombstone dropped before the room heard of it cannot be
// named in removed, so the board goes out whole and the element still goes.
func TestBoardEvictionReachesClients(t *testing.T) {
	r := newDeltaBoard(t, "Board evictions")
	ws := r.join(r.fac)
	r.apply(r.fac, 200, "", noteOp(1), noteOp(2))
	r.next(ws)
	c := r.client(r.fac)
	r.bump(`with gone as (update board_elements set deleted_at = now(),
		changed_version = (select version + 1 from sessions where id = $1) where session_id = $1 and id = '` + boardID(1) + `')
		insert into board_elements (session_id, id, type, x, y, w, h, z, changed_version, deleted_at)
		select $1, gen_random_uuid(), 'note', 0, 0, 50, 50, 'a', 1000000, now() from generate_series(1, 298)`)
	r.apply(r.fac, 200, "", noteOp(3))
	_, f := r.next(ws)
	if r.count("select count(*) from board_elements where session_id = $1 and id = $2", boardID(1)) != 0 {
		t.Fatal("the deleted note was not evicted")
	}
	if f.State.Delta != nil || !slices.Equal(f.ids(), []string{boardID(2), boardID(3)}) {
		t.Fatalf("got delta %+v with %v, want a full snapshot without the evicted note", f.State.Delta, f.ids())
	}
	c.apply(t, f)
	if fresh := r.client(r.fac); !reflect.DeepEqual(c, fresh) {
		t.Fatalf("ended at %+v, want %+v", c, fresh)
	}
}

// A state the hub did not take was not sent, so the next delta covers it too.
func TestBoardDeltaCoversARefusedSend(t *testing.T) {
	r := newDeltaBoard(t, "Board refused")
	ws := r.join(r.fac)
	r.apply(r.fac, 200, "", noteOp(1), noteOp(2))
	_, first := r.next(ws)

	// The same room through an app whose hub can be swapped without a race.
	live, stopped := r.app.hub, hub.New()
	stopped.Shutdown()
	r.app = r.secondApp()
	r.broadcast(false)
	r.next(ws)
	r.bump(touch(1))
	r.app.hub = stopped
	if got := r.app.broadcastLocal(t.Context(), r.id, false); got != roomDeliveryFailed {
		t.Fatalf("a stopped hub took the state: %v", got)
	}
	r.app.hub = live
	r.bump(touch(2))
	r.broadcast(false)
	_, f := r.next(ws)
	r.wantDelta(f, first.Version, []string{boardID(1), boardID(2)}, nil)
}

// Commits that arrive together share broadcasts. Each delta still starts where
// the frame before it ended, and the last one leaves nothing out.
func TestBoardDeltasChainUnderConcurrentCommits(t *testing.T) {
	const commits, held = 50, 5
	r := newDeltaBoard(t, "Board burst")
	ws := r.join(r.fac)
	c := r.client(r.fac)
	last := c.version + commits
	// Until this many broadcasts wait for the gate, so that they share a frame.
	cast := r.app.casts.enter(r.id)
	cast.gate <- struct{}{}
	base := cast.asked.Load() // a broadcast from the join may already have asked
	release := sync.OnceFunc(func() {
		<-cast.gate
		r.app.casts.leave(r.id, cast)
	})
	defer release()
	var wg sync.WaitGroup
	for i := range commits {
		who := r.fac
		if i%2 == 1 {
			who = r.guest
		}
		wg.Go(func() {
			body := fmt.Sprintf(`{"batch_id":%q,"ops":[%s]}`, boardID(i), noteOp(i))
			if out, err := doJSONStatus(t, r.srv, "POST", "/api/sessions/"+r.id+"/actions/apply", body, who); err != nil || out["version"] == nil {
				t.Errorf("commit %d: %v %v", i, out, err)
			}
		})
	}
	for deadline := time.Now().Add(10 * time.Second); cast.asked.Load() < base+held; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the commits never reached their broadcasts")
		}
	}
	release()
	frames, deltas := 0, 0
	for c.version < last {
		_, f := r.next(ws)
		if d := f.State.Delta; d != nil {
			if d.FromVersion != c.version || f.Version <= c.version {
				t.Fatalf("a delta from %d to %d after version %d", d.FromVersion, f.Version, c.version)
			}
			deltas++
		} else if f.Version < c.version {
			t.Fatalf("a full snapshot at %d after version %d", f.Version, c.version)
		}
		// A build can already hold the next commit, whose own broadcast then has
		// no newer version to send and goes out in full.
		c.apply(t, f)
		frames++
	}
	wg.Wait()
	if deltas == 0 {
		t.Error("every frame was a full snapshot")
	}
	if frames > commits-held+1 {
		t.Errorf("%d frames for %d commits, %d of which waited together", frames, commits, held)
	}
	if fresh := r.client(r.fac); len(fresh.elements) != commits || !reflect.DeepEqual(c, fresh) {
		t.Fatalf("ended with %d elements, a fresh read has %d", len(c.elements), len(fresh.elements))
	}
}

// What was undone between two sends reaches the room as it ended up.
func TestBoardDeltaAfterChangesThatCancelOut(t *testing.T) {
	r := newDeltaBoard(t, "Board undone")
	ws := r.join(r.fac)
	commit := func(ops ...string) {
		t.Helper()
		r.apply(r.fac, 200, "", ops...)
		r.next(ws) // the server's own broadcast of it
	}
	commit(noteOp(1), noteOp(2))
	quiet := *r
	quiet.app = r.secondApp()
	quiet.broadcast(false)
	_, f := r.next(ws)
	for _, c := range []struct {
		first, second    string
		changed, removed []string
	}{
		{op("delete", 1, ``), restoreOp(1, 2), []string{boardID(1)}, nil},
		{noteOp(3), op("delete", 3, ``), nil, []string{boardID(3)}},
	} {
		from := f.Version
		commit(c.first)
		commit(c.second)
		quiet.broadcast(false)
		_, f = r.next(ws)
		if f.Version != from+2 {
			t.Fatalf("version %d, want both commits after %d", f.Version, from)
		}
		r.wantDelta(f, from, c.changed, c.removed)
	}
}

// A tab that connects while a commit goes out misses that frame and holds the
// state from before it. The next delta shows the gap, or, with no other commit,
// the snapshot that joining triggers closes it.
func TestBoardTabThatMissesACommit(t *testing.T) {
	for _, another := range []bool{true, false} {
		t.Run(fmt.Sprintf("another commit %t", another), func(t *testing.T) {
			r := newDeltaBoard(t, "Board seam")
			var armed atomic.Bool
			registered, attach, presence := make(chan struct{}), make(chan struct{}), make(chan struct{})
			finishAttach, sendPresence := sync.OnceFunc(func() { close(attach) }), sync.OnceFunc(func() { close(presence) })
			defer sendPresence()
			defer finishAttach()
			seen, changed := r.app.hub.OnFacilitatorSeen, r.app.hub.OnPresenceChange
			r.app.hub.OnFacilitatorSeen = func(sessionID, userID string) {
				if armed.Load() { // registered, but not yet sent its first frame
					close(registered)
					<-attach
				}
				seen(sessionID, userID)
			}
			r.app.hub.OnPresenceChange = func(sessionID string) {
				if armed.Load() {
					<-presence
				}
				changed(sessionID)
			}
			ws := r.join(r.fac)
			armed.Store(true)
			tab, _, err := dialWS(t, r.srv, r.id, r.fac, testOrigin) // the same person, so presence stays as it was
			if err != nil {
				t.Fatal(err)
			}
			defer tab.Close()
			select {
			case <-registered:
			case <-time.After(10 * time.Second):
				t.Fatal("the second tab never registered")
			}
			r.apply(r.fac, 200, "", noteOp(1))
			_, missed := r.next(ws)
			finishAttach()

			held := &boardClient{}
			_, f := r.next(tab)
			held.apply(t, f)
			if held.version != missed.Version-1 || len(held.elements) != 0 {
				t.Fatalf("the tab holds %+v, want the state before version %d", held, missed.Version)
			}
			if another {
				r.apply(r.fac, 200, "", noteOp(2))
				_, f = r.next(tab)
				r.wantDelta(f, missed.Version, []string{boardID(2)}, nil)
				if f.State.Delta.FromVersion <= held.version {
					t.Fatalf("a delta from %d hides the gap after version %d", f.State.Delta.FromVersion, held.version)
				}
				return
			}
			sendPresence()
			_, f = r.next(tab)
			if f.State.Delta != nil || f.Version != missed.Version {
				t.Fatalf("got version %d with delta %+v, want a full snapshot at %d", f.Version, f.State.Delta, missed.Version)
			}
			held.apply(t, f)
			if fresh := r.client(r.fac); !reflect.DeepEqual(held, fresh) {
				t.Fatalf("the tab ended at %+v, want %+v", held, fresh)
			}
		})
	}
}

// Deleted text stays in the database: a state build does not read it.
func TestBoardStateLeavesDeletedTextBehind(t *testing.T) {
	r := newDeltaBoard(t, "Board tombstones")
	r.apply(r.fac, 200, "", noteOp(1), op("create", 2, `,"type":"note","x":0,"y":0,"w":50,"h":50,"z":"a","text":"erase me","props":{"color":"purple"}`))
	r.apply(r.fac, 200, "", op("delete", 2, ``))
	env, err := r.app.kinds.BuildEnvelope(t.Context(), r.pool, r.app.presence, r.app.sessions, r.id)
	if err != nil {
		t.Fatal(err)
	}
	held := fmt.Sprintf("%+v", env.State) // unexported fields too
	if !strings.Contains(held, "note 1") || !strings.Contains(held, boardID(2)) {
		t.Fatalf("the state lacks the live note or the deleted one's id: %s", held)
	}
	if strings.Contains(held, "erase me") || strings.Contains(held, "purple") {
		t.Fatalf("the state holds a deleted element's content: %s", held)
	}
	// The facilitator can still list it in full.
	if out := r.send(r.fac, "list-deleted", "{}", 200, ""); !strings.Contains(fmt.Sprint(out), "erase me") {
		t.Fatalf("list-deleted = %v", out)
	}
}

// Someone who joins between two sends starts from a state the room was never
// sent. A change undone before the next send still has to reach them.
func TestBoardDeltaCorrectsAJoiner(t *testing.T) {
	r := newDeltaBoard(t, "Board joiner")
	ws := r.join(r.fac)
	r.apply(r.fac, 200, "", noteOp(1))
	_, before := r.next(ws)
	r.bump("with s as (update boards set frozen = true where session_id = $1) update sessions set title = 'Other' where id = $1")
	joiner := r.client(r.guest)
	if !joiner.frozen || joiner.title != "Other" {
		t.Fatalf("the joiner starts from %+v", joiner)
	}
	r.bump("with s as (update boards set frozen = false where session_id = $1) update sessions set title = 'Room' where id = $1")
	r.broadcast(false)
	_, f := r.next(ws)
	r.wantDelta(f, before.Version, nil, nil)
	joiner.apply(t, f)
	if fresh := r.client(r.guest); joiner.frozen || !reflect.DeepEqual(joiner, fresh) {
		t.Fatalf("the joiner ended at %+v, want %+v", joiner, fresh)
	}
}

func TestBoardsKeepSeparateDeliveryState(t *testing.T) {
	one := newDeltaBoard(t, "Board pair")
	resp, out := createSession(t, one.srv, "board-pair", board.Name, "Second", one.fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create: %d %v", resp.StatusCode, out)
	}
	two := *one
	two.boardRoom = &boardRoom{t: t, pool: one.pool, srv: one.srv, id: out["id"].(string), batch: 800000}
	first, second := one.join(one.fac), two.join(two.fac)
	at := one.client(one.fac).version
	for n := 1; n <= 3; n++ {
		one.apply(one.fac, 200, "", noteOp(n))
		_, f := one.next(first)
		one.wantDelta(f, at, []string{boardID(n)}, nil)
		at = f.Version
	}
	from := two.client(two.fac).version
	two.apply(two.fac, 200, "", noteOp(9))
	_, f := two.next(second)
	two.wantDelta(f, from, []string{boardID(9)}, nil)
	one.apply(one.fac, 200, "", op("delete", 1, ``))
	_, f = one.next(first)
	one.wantDelta(f, at, nil, []string{boardID(1)})
}

func TestDeliveryStateIsBounded(t *testing.T) {
	var casts roomCasts
	for i := range maxDeliveries + 10 {
		casts.record(strconv.Itoa(i), delivery{version: int64(i)})
		if d, ok := casts.last(strconv.Itoa(i)); !ok || d.version != int64(i) {
			t.Fatalf("room %d was not recorded: %+v", i, d)
		}
	}
	if len(casts.delivered) != maxDeliveries {
		t.Fatalf("%d rooms kept, want %d", len(casts.delivered), maxDeliveries)
	}
	// A room already in a full map pushes nobody out.
	kept := slices.Sorted(maps.Keys(casts.delivered))
	casts.record(kept[0], delivery{version: -1})
	if !slices.Equal(kept, slices.Sorted(maps.Keys(casts.delivered))) {
		t.Fatal("updating a room pushed another one out")
	}
}

// Every other kind is sent the plain envelope, byte for byte, change after change.
func TestOtherKindsAreSentWhole(t *testing.T) {
	srv, pool, plugins, host := hostServer(t)
	a := host.Sessions.(*pluginSessions).app
	custom := "whole" + randomKindSuffix(t)
	in := installIn(t, plugins, defaultOrg(t, pool), plugin.KindDef{Kind: custom, Display: "Whole"})
	_ = host.Kinds.Unregister(custom)
	if err := host.Kinds.Register(session.Kind{Name: custom, OrgID: in.OrgID, NewConfig: func() any { return new(json.RawMessage) },
		State: func(context.Context, *pgxpool.Pool, store.Session) (any, error) {
			return map[string]any{"frozen": false, "elements": []int{1}}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	fac := signup(t, srv, "Fay")
	createSpace(t, srv, "Other kinds", fac)
	for _, kind := range []string{"poker", "standup", "core.retro", custom} {
		resp, out := createSession(t, srv, "other-kinds", kind, "Room", fac)
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("create %s: %d %v", kind, resp.StatusCode, out)
		}
		id := out["id"].(string)
		ws, _, err := dialWS(t, srv, id, fac, testOrigin)
		if err != nil {
			t.Fatal(err)
		}
		defer ws.Close()
		consumePresenceFrames(t, ws)
		for range 2 {
			if _, err := pool.Exec(t.Context(), "update sessions set version = version + 1 where id = $1", id); err != nil {
				t.Fatal(err)
			}
			if got := a.broadcastLocal(t.Context(), id, false); got != roomDeliverySent {
				t.Fatalf("broadcast = %v", got)
			}
			ws.SetReadDeadline(time.Now().Add(10 * time.Second))
			_, got, err := ws.ReadMessage()
			if err != nil {
				t.Fatal(err)
			}
			env, err := a.kinds.BuildEnvelope(t.Context(), pool, a.presence, a.sessions, id)
			if err != nil {
				t.Fatal(err)
			}
			var sent struct{ ServerTime time.Time }
			if err := json.Unmarshal(got, &sent); err != nil {
				t.Fatal(err)
			}
			env.ServerTime = sent.ServerTime
			if want, _ := json.Marshal(env); !bytes.Equal(got, want) {
				t.Errorf("%s was sent\n%s\nwant\n%s", kind, got, want)
			}
		}
	}
	if n := len(a.casts.delivered); n != 0 {
		t.Errorf("%d other rooms have delivery state", n)
	}
}

// fill makes a full board: 30 people in the room, 5 notes each, 80 characters
// of text on every note.
func (r *deltaBoard) fill() {
	r.exec(`with people as (
			insert into users (name) select 'Participant ' || n from generate_series(1, 28) n returning id),
		joined as (insert into members (space_id, user_id) select s.space_id, p.id from people p, sessions s where s.id = $1),
		seated as (insert into session_participants (session_id, user_id) select $1, id from people),
		present as (insert into session_presence (session_id, user_id, replica_id) select $1, id, 'peer' from (
			select id from people union all select id from users where name = 'Gus') p),
		authors as (select id, row_number() over () - 1 as n from (
			select id from people union all select id from users where name in ('Fay', 'Gus')) a)
		insert into board_elements (session_id, id, type, author_id, x, y, w, h, z, text, props, changed_version)
		select $1, ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'note', a.id,
			i * 137.5, i * 91.25, 200, 160, 'a' || lpad(i::text, 3, '0'), rpad('Note ' || i, 80, ' lorem ipsum'), '{"color":"yellow"}', 1
		from generate_series(1, 150) i join authors a on a.n = i % 30`)
}

// The load the design is sized for: 150 elements, 30 people, 5 commits a second.
func TestBoardFrameSizes(t *testing.T) {
	r := newDeltaBoard(t, "Board sizes")
	ws := r.join(r.fac)
	r.fill()
	r.bump("")
	r.broadcast(true)
	full, f := r.next(ws)
	if f.State.Delta != nil || len(f.State.Elements) != 150 || bytes.Count(full, []byte(`"acceptsThrows"`)) != 30 {
		t.Fatalf("the snapshot has %d elements and %d people", len(f.State.Elements), bytes.Count(full, []byte(`"acceptsThrows"`)))
	}
	last := f.Version
	r.apply(r.fac, 200, "", op("move", 7, `,"x":12.5,"y":40`))
	delta, f := r.next(ws)
	r.wantDelta(f, last, []string{boardID(7)}, nil)
	const people, commits = 30, 5
	for name, frame := range map[string][]byte{"full": full, "delta": delta} {
		each := float64(len(frame)*8*commits) / 1e6
		t.Logf("%s: %d bytes, %.2f Mbit/s per recipient, %.1f Mbit/s for the room", name, len(frame), each, each*people)
	}
	if len(delta)*5 > len(full) {
		t.Errorf("a one-element delta is %d bytes against %d in full", len(delta), len(full))
	}
}

// A reader that stops is dropped; one that reads stays and gets the next delta.
func TestBoardStalledReaderIsDroppedAlone(t *testing.T) {
	r := newDeltaBoard(t, "Board stalled")
	ws := r.join(r.fac)
	r.fill()
	r.broadcast(false)
	r.next(ws)
	// The same person in a second tab, so its going changes nobody's presence.
	stalled, _, err := dialWS(t, r.srv, r.id, r.fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer stalled.Close()
	r.next(ws) // the second tab joining
	for sent := 0; r.app.hub.Len() == 2; sent++ {
		if sent == 2000 { // over 100 MB unread
			t.Fatal("the stalled reader was never dropped")
		}
		r.broadcast(false)
		r.next(ws)
	}
	last := r.client(r.fac).version
	r.apply(r.fac, 200, "", op("move", 7, `,"x":1,"y":1`))
	_, f := r.next(ws)
	for f.State.Delta == nil && f.Version == last { // the presence rebroadcast after the drop
		_, f = r.next(ws)
	}
	r.wantDelta(f, last, []string{boardID(7)}, nil)
}
