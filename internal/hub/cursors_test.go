package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const dragID = "00000000-0000-4000-8000-000000000001"

// cursorHub is a hub whose clients can wait for the server to finish with each
// frame they send, so a dropped frame needs no sleep to observe.
type cursorHub struct {
	*Hub
	t       *testing.T
	handled chan struct{}
	onConn  func(*Conn)
}

func newCursorHub(t *testing.T) *cursorHub {
	h := &cursorHub{Hub: New(), t: t, handled: make(chan struct{}, 64)}
	h.CursorsOpen = func(state []byte) bool { return string(state) == `{"open":true}` }
	h.wrapReader = func(c *Conn, next func() (int, []byte, error)) func() (int, []byte, error) {
		if h.onConn != nil {
			h.onConn(c)
		}
		first := true
		return func() (int, []byte, error) {
			if !first {
				h.handled <- struct{}{}
			}
			first = false
			return next()
		}
	}
	t.Cleanup(h.Shutdown)
	return h
}

func (h *cursorHub) dial(user string, auth SessionAuth) (ws *websocket.Conn, attached <-chan struct{}) {
	h.t.Helper()
	done := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ws, err := (&websocket.Upgrader{}).Upgrade(w, r, nil); err == nil {
			h.AttachAuthenticated(ws, "board", user, nil, auth)
			close(done)
		}
	}))
	h.t.Cleanup(srv.Close)
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(func() { ws.Close() })
	return ws, done
}

func (h *cursorHub) join(user string) *websocket.Conn {
	h.t.Helper()
	ws, attached := h.dial(user, SessionAuth{Cursors: true})
	wait(h.t, attached, "attach")
	return ws
}

// setOpen returns once the owner loop has applied the state. OfferRoomState
// returns when the loop accepts it, and a frame sent before then is refused.
func (h *cursorHub) setOpen(open bool) {
	h.t.Helper()
	msg := []byte(fmt.Sprintf(`{"open":%t}`, open))
	if !h.OfferRoomState(h.t.Context(), "board", msg, msg) {
		h.t.Fatal("room state refused")
	}
	h.Connected("board") // the loop answers only after it has applied the state
}

// send writes one frame and returns once the server has dealt with it.
func (h *cursorHub) send(ws *websocket.Conn, msg string) {
	h.t.Helper()
	if err := ws.WriteMessage(websocket.TextMessage, []byte(msg)); err != nil {
		h.t.Fatal(err)
	}
	wait(h.t, h.handled, "the server to handle a frame")
}

func (h *cursorHub) room() *cursorRoom {
	h.t.Helper()
	v, ok := h.cursorRooms.Load("board")
	if !ok {
		h.t.Fatal("no cursor room")
	}
	return v.(*cursorRoom)
}

// conn returns a registered connection of user's.
func (h *cursorHub) conn(user string) *Conn {
	h.t.Helper()
	h.Connected("board") // orders this read after the registration
	for c := range h.rooms["board"] {
		if c.UserID == user {
			return c
		}
	}
	h.t.Fatalf("%s is not connected", user)
	return nil
}

func wait(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

func at(x int) string { return fmt.Sprintf(`{"cursor":{"x":%d,"y":2}}`, x) }

// shown renders a cursor frame as sorted "user:x" or "user:gone" entries.
func shown(t *testing.T, msg []byte) string {
	t.Helper()
	var frame struct {
		Cursors []struct {
			UserID string   `json:"userId"`
			X      *float64 `json:"x"`
			Gone   bool     `json:"gone"`
		} `json:"cursors"`
	}
	if err := json.Unmarshal(msg, &frame); err != nil {
		t.Fatalf("bad cursor frame %s: %v", msg, err)
	}
	var out []string
	for _, c := range frame.Cursors {
		if c.Gone == (c.X != nil) {
			t.Fatalf("entry is not either a position or gone: %s", msg)
		}
		if c.Gone {
			out = append(out, c.UserID+":gone")
		} else {
			out = append(out, fmt.Sprintf("%s:%v", c.UserID, *c.X))
		}
	}
	slices.Sort(out)
	return strings.Join(out, " ")
}

// expectCursors requires ws's next cursor frame to show exactly want.
func expectCursors(t *testing.T, ws *websocket.Conn, want string) {
	t.Helper()
	ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		_, msg, err := ws.ReadMessage()
		if err != nil {
			t.Fatalf("waiting for %q: %v", want, err)
		}
		if !bytes.HasPrefix(msg, []byte(`{"cursors"`)) {
			continue
		}
		if got := shown(t, msg); got != want {
			t.Fatalf("cursors = %q, want %q", got, want)
		}
		return
	}
}

func TestParseCursor(t *testing.T) {
	ids := func(n int) string { return strings.TrimSuffix(strings.Repeat(`"`+dragID+`",`, n), ",") }
	drag := func(rest string) string { return `{"cursor":{"x":1,"y":2,"drag":{` + rest + `}}}` }
	for msg, want := range map[string]string{
		at(1): `{"userId":"u","x":1,"y":2}`,
		drag(`"ids":[` + ids(1) + `],"dx":3,"dy":-4`):         `{"userId":"u","x":1,"y":2,"drag":{"ids":["` + dragID + `"],"dx":3,"dy":-4}}`,
		drag(`"box":{"x":0,"y":0,"w":5,"h":6},"dx":3,"dy":4`): `{"userId":"u","x":1,"y":2,"drag":{"box":{"x":0,"y":0,"w":5,"h":6},"dx":3,"dy":4}}`,
	} {
		if got := string(parseCursor("u", []byte(msg))); got != want {
			t.Errorf("%s\n got %s\nwant %s", msg, got, want)
		}
	}
	if full := drag(`"ids":[` + ids(50) + `],"dx":3,"dy":4`); parseCursor("u", []byte(full)) == nil || len(full) > 4096 {
		t.Errorf("a drag of 50 elements is refused, or is over the read limit at %d bytes", len(full))
	}
	for _, msg := range []string{
		``, `x`, `null`, `[]`, `{}`, `{"cursor":null}`, at(1) + at(2), at(1) + `x`,
		`{"cursor":{"x":1}}`, `{"cursor":{"x":null,"y":2}}`, `{"cursor":{"x":"1","y":2}}`,
		`{"cursor":{"x":NaN,"y":2}}`, `{"cursor":{"x":1e999,"y":2}}`, `{"cursor":{"x":200001,"y":2}}`, `{"cursor":{"x":1,"y":-200001}}`,
		`{"cursor":{"x":1,"y":2,"userId":"other"}}`, `{"cursor":{"x":1,"y":2},"sessionId":"other"}`,
		drag(``), drag(`"dx":1,"dy":1`), drag(`"ids":[],"dx":1,"dy":1`), drag(`"ids":[` + ids(1) + `],"dx":1`),
		drag(`"ids":[` + ids(51) + `],"dx":1,"dy":1`), drag(`"ids":["nope"],"dx":1,"dy":1`),
		drag(`"ids":[` + ids(1) + `],"box":{"x":0,"y":0,"w":5,"h":6},"dx":1,"dy":1`),
		drag(`"box":{"x":0,"y":0,"w":-5,"h":6},"dx":1,"dy":1`), drag(`"box":{"x":0,"y":0,"w":5},"dx":1,"dy":1`),
		drag(`"ids":[` + ids(1) + `],"dx":1e9,"dy":1`),
	} {
		if got := parseCursor("u", []byte(msg)); got != nil {
			t.Errorf("accepted %s as %s", msg, got)
		}
	}
}

func TestCursorsAreRelayedUntilTheRoomCloses(t *testing.T) {
	h := newCursorHub(t)
	a, b := h.join("a"), h.join("b")
	h.send(a, at(1)) // nothing has said the board is open yet
	h.setOpen(true)
	h.send(b, at(2))
	expectCursors(t, a, "b:2")
	expectCursors(t, b, "b:2")

	h.send(b, at(2)) // no change, so nothing goes out for it
	h.send(a, `{"cursor":{"x":"bad"}}`)
	h.send(a, at(3))
	expectCursors(t, b, "a:3")

	h.setOpen(false) // frozen or ended
	h.send(a, at(4))
	h.setOpen(true)
	c := h.join("c")
	h.send(b, at(5))
	expectCursors(t, c, "b:5")
	expectCursors(t, b, "b:5")
}

func TestCursorsNeedTheSwitchAndABoard(t *testing.T) {
	for name, tc := range map[string]struct {
		off  bool
		auth SessionAuth
	}{
		"switch off": {off: true, auth: SessionAuth{Cursors: true}},
		"other room": {},
	} {
		h := newCursorHub(t)
		if tc.off {
			h.CursorsOpen = nil
		}
		h.AllowCursor = func(string, string) bool { t.Errorf("%s: a frame got past admission", name); return true }
		ws, attached := h.dial("a", tc.auth)
		wait(t, attached, "attach")
		h.setOpen(true)
		h.send(ws, at(1))
		if _, ok := h.cursorRooms.Load("board"); ok {
			t.Errorf("%s: the room holds cursor state", name)
		}
	}
}

func TestCursorFromUnconfirmedConnectionIsDropped(t *testing.T) {
	h := newCursorHub(t)
	checking, release := make(chan struct{}), make(chan struct{})
	h.ValidateMembership = func(_ context.Context, _, _, user string) (bool, error) {
		if user == "late" {
			close(checking)
			<-release
		}
		return true, nil
	}
	a := h.join("a")
	h.setOpen(true)
	late, attached := h.dial("late", SessionAuth{Cursors: true, SpaceID: "space"})
	wait(t, checking, "the membership check")
	h.send(late, at(1))
	h.send(a, at(2))
	expectCursors(t, a, "a:2")
	close(release)
	wait(t, attached, "attach")
	h.send(late, at(3))
	expectCursors(t, a, "late:3")
}

func TestCursorLimiterDropsSilently(t *testing.T) {
	h := newCursorHub(t)
	h.AllowCursor = func(sessionID, userID string) bool { return sessionID == "board" && userID != "a" }
	a, b := h.join("a"), h.join("b")
	h.setOpen(true)
	h.send(a, at(1))
	h.send(b, at(2))
	expectCursors(t, a, "b:2")
}

func TestOversizedFrameClosesOnlyItsSender(t *testing.T) {
	h := newCursorHub(t)
	a, b := h.join("a"), h.join("b")
	h.setOpen(true)
	if err := a.WriteMessage(websocket.TextMessage, make([]byte, 4097)); err != nil {
		t.Fatal(err)
	}
	a.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		if _, _, err := a.ReadMessage(); err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				t.Fatal("the sender is still connected")
			}
			break
		}
	}
	h.send(b, at(2))
	expectCursors(t, b, "b:2")
}

func TestKickClearsTheCursor(t *testing.T) {
	h := newCursorHub(t)
	a, b := h.join("a"), h.join("b")
	h.setOpen(true)
	h.send(a, at(1))
	expectCursors(t, b, "a:1")
	kicked := h.conn("a")
	h.DisconnectSessionMember("board", "a", "bye")
	// A frame the read pump had let through before the kick must not return.
	h.submit(cursorEvent{conn: kicked, data: []byte(`{"userId":"a","x":9,"y":9}`)})
	expectCursors(t, b, "a:gone")
	h.send(b, at(2))
	expectCursors(t, b, "b:2")
	a.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		if _, _, err := a.ReadMessage(); err != nil {
			if !websocket.IsCloseError(err, CloseRemovedFromSession) {
				t.Fatalf("kicked socket closed with %v", err)
			}
			break
		}
	}
}

func TestShutdownStopsTheCursorTick(t *testing.T) {
	h := newCursorHub(t)
	a := h.join("a")
	h.setOpen(true)
	h.send(a, at(1))
	room := h.room()
	h.Shutdown()
	if _, ok := h.cursorRooms.Load("board"); ok || room.timer != nil {
		t.Fatal("cursor state or its timer outlived the hub")
	}
}

// ownerHub is a hub with no owner loop, so a test can take its place and step
// ticks by hand.
func ownerHub(t *testing.T, users ...string) (*Hub, *cursorRoom, []*Conn) {
	h := &Hub{done: make(chan struct{}), rooms: map[string]map[*Conn]struct{}{"board": {}}, timers: map[string]*time.Timer{}}
	close(h.done) // lets a timer that fires give up at once
	var conns []*Conn
	for _, user := range users {
		c := &Conn{UserID: user, SessionID: "board", hub: h, cursors: make(chan []byte, 1)}
		c.broadcastReady.Store(true)
		h.rooms["board"][c] = struct{}{}
		h.joinCursors(c)
		conns = append(conns, c)
	}
	room := conns[0].cursorRoom
	room.open.Store(true)
	t.Cleanup(room.stop)
	return h, room, conns
}

func TestCursorEntriesReachEachConnectionOnce(t *testing.T) {
	h, room, conns := ownerHub(t, "a", "b")
	a, slow := conns[0], conns[1]
	tick := func() { h.flushCursors(cursorTickEvent{sessionID: "board", room: room}) }
	store := func(c *Conn, x int) { h.storeCursor(cursorEvent{conn: c, data: parseCursor(c.UserID, []byte(at(x)))}) }
	expect := func(c *Conn, want string) {
		t.Helper()
		got := ""
		select {
		case frame := <-c.cursors:
			got = shown(t, frame)
			c.cursorBusy.Store(false) // as the writer does
		default:
		}
		if got != want {
			t.Fatalf("%s was sent %q, want %q", c.UserID, got, want)
		}
	}
	store(a, 1)
	tick()
	expect(a, "a:1")
	store(slow, 2)
	tick()
	expect(a, "b:2")
	tick()
	expect(a, "")
	store(a, 9)
	tick()
	expect(a, "a:9")
	expect(slow, "a:1") // the frame that was waiting, then all it missed
	tick()
	expect(slow, "a:9 b:2")
	tick()
	expect(slow, "")

	// Expiry clears an entry, tells the room once, and ends the tick.
	room.entries["a"].at = time.Now().Add(-cursorTTL)
	room.entries["b"].at = time.Now().Add(-cursorTTL)
	tick()
	expect(a, "a:gone b:gone")
	expect(slow, "a:gone b:gone")
	if room.timer != nil {
		t.Fatal("the tick runs with no live cursor")
	}

	// Closing drops what is stored and what is waiting in a slot.
	store(a, 3)
	tick()
	h.setCursorsOpen("board", false)
	expect(a, "")
	expect(slow, "")
	if len(room.entries) != 0 || room.timer != nil {
		t.Fatal("a closed room kept its cursors")
	}

	// One of a person's two connections closing clears only its own cursor.
	room.open.Store(true)
	h2 := &Conn{UserID: "a", SessionID: "board", hub: h, cursors: make(chan []byte, 1)}
	h.joinCursors(h2)
	store(a, 4)
	tick()
	expect(slow, "a:4")
	h.leaveCursors(h2, false)
	tick()
	expect(slow, "")
	h.leaveCursors(a, false)
	tick()
	expect(slow, "a:gone")
}

func TestRoomFramesGoBeforeCursors(t *testing.T) {
	h := newCursorHub(t)
	started, release := make(chan struct{}), make(chan struct{})
	h.onConn = func(c *Conn) {
		write := c.writeMessage
		c.writeMessage = func(kind int, data []byte) error {
			if string(data) == "first" {
				close(started)
				<-release
			}
			return write(kind, data)
		}
	}
	ws := h.join("a")
	h.setOpen(true)
	c, room := h.conn("a"), h.room()
	h.Broadcast("board", []byte("first"))
	wait(t, started, "the blocked write")
	for i := range 10 * sendBuffer {
		h.submit(cursorEvent{conn: c, data: parseCursor("a", []byte(at(i)))})
		h.submit(cursorTickEvent{sessionID: "board", room: room})
	}
	for range 5 {
		h.Broadcast("board", []byte("room"))
	}
	close(release)
	ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	for _, want := range []string{`{"open":true}`, "first", "room", "room", "room", "room", "room", `{"cursors":[{"userId":"a","x":0,"y":2}]}`, `{"cursors":[{"userId":"a","x":159,"y":2}]}`} {
		if _, got, err := ws.ReadMessage(); err != nil || string(got) != want {
			t.Fatalf("got %s (%v), want %s", got, err, want)
		}
	}
}

// bulky is an entry as large as a drag of 50 elements makes it.
func bulky(user string, x int) []byte {
	ids := strings.TrimSuffix(strings.Repeat(`"`+dragID+`",`, maxDragIDs), ",")
	return parseCursor(user, []byte(fmt.Sprintf(`{"cursor":{"x":%d,"y":0,"drag":{"ids":[%s],"dx":1,"dy":1}}}`, x, ids)))
}

// The client reads nothing for longer than the write deadline while 100 people
// drag 50 elements each, far more than the sockets can hold.
func TestStalledReaderSurvivesCursorTraffic(t *testing.T) {
	h := newCursorHub(t)
	h.onConn = func(c *Conn) {
		if err := c.ws.NetConn().(*net.TCPConn).SetWriteBuffer(64 << 10); err != nil {
			t.Error(err)
		}
	}
	ws := h.join("a")
	if err := ws.NetConn().(*net.TCPConn).SetReadBuffer(16 << 10); err != nil {
		t.Fatal(err)
	}
	h.setOpen(true)
	var movers []*Conn
	for i := range 100 {
		// Registered, but with no socket of its own to serve.
		c := &Conn{UserID: fmt.Sprint("m", i), SessionID: "board", hub: h.Hub, wantsCursors: true, cancel: func() {},
			stop: make(chan struct{}), send: make(chan []byte), writerDone: make(chan struct{})}
		close(c.writerDone)
		accepted := make(chan bool, 1)
		h.submit(registerEvent{conn: c, accepted: accepted})
		<-accepted
		movers = append(movers, c)
	}
	tick := time.NewTicker(cursorTick)
	defer tick.Stop()
	const roomFrames = 10
	total := int((writeDeadline + 2*time.Second) / cursorTick)
	for i := range total {
		for _, c := range movers {
			h.submit(cursorEvent{conn: c, data: bulky(c.UserID, i)})
		}
		if i%(total/roomFrames) == 0 {
			h.Broadcast("board", []byte("room"))
		}
		<-tick.C
	}
	if !slices.Contains(h.Connected("board"), "a") {
		t.Fatal("cursor traffic disconnected a stalled reader")
	}
	// Reading again catches up on every room frame and everyone's last position.
	ws.SetReadDeadline(time.Now().Add(9 * time.Second))
	rooms, current := 0, map[string]bool{}
	for rooms < roomFrames || len(current) < len(movers) {
		_, msg, err := ws.ReadMessage()
		if err != nil {
			t.Fatalf("after %d room frames and %d people: %v", rooms, len(current), err)
		}
		if string(msg) == "room" {
			rooms++
		} else if bytes.HasPrefix(msg, []byte(`{"cursors"`)) {
			for _, c := range strings.Fields(shown(t, msg)) {
				if user, x, _ := strings.Cut(c, ":"); x == fmt.Sprint(total-1) {
					current[user] = true
				}
			}
		}
	}
}

// A cursor pong only opens the cursor window. In a room without cursors the
// payload means nothing, and the pong is like any other.
func TestCursorPongDoesNotRefreshPresence(t *testing.T) {
	for name, tc := range map[string]struct {
		cursors, off bool
		want         int32
	}{
		"board":             {cursors: true, want: 2}, // on attach, then the ordinary pong
		"board, switch off": {cursors: true, off: true, want: 3},
		"other room":        {want: 3},
	} {
		h := newCursorHub(t)
		if tc.off {
			h.CursorsOpen = nil
		}
		var seen atomic.Int32
		h.OnFacilitatorSeen = func(string, string) { seen.Add(1) }
		ws, attached := h.dial("a", SessionAuth{Cursors: tc.cursors})
		wait(t, attached, "attach")
		for _, data := range []string{cursorPing, ""} {
			if err := ws.WriteControl(websocket.PongMessage, []byte(data), time.Now().Add(time.Second)); err != nil {
				t.Fatal(err)
			}
		}
		h.send(ws, "{}") // read after both pongs
		h.Shutdown()     // waits for every callback
		if got := seen.Load(); got != tc.want {
			t.Errorf("%s: presence refreshed %d times, want %d", name, got, tc.want)
		}
	}
}

// pump sends c changing cursors, big enough to shut its window, until the test ends.
func (h *cursorHub) pump(c *Conn) {
	pad := strings.Repeat("x", 14<<10)
	go func() {
		for i := 0; h.submitContext(h.t.Context(), cursorEvent{conn: c, data: []byte(fmt.Sprintf(`{"userId":"a","x":%d,"y":0,"pad":%q}`, i, pad))}); i++ {
			time.Sleep(cursorTick / 2)
		}
	}()
}

func TestAnsweringOnlyCursorPingsTimesOut(t *testing.T) {
	h := newCursorHub(t)
	h.pingEvery, h.pongWait = 50*time.Millisecond, time.Second
	ws := h.join("a")
	answered := 0
	ws.SetPingHandler(func(data string) error {
		if data != cursorPing {
			return nil
		}
		answered++
		return ws.WriteControl(websocket.PongMessage, []byte(data), time.Now().Add(time.Second))
	})
	h.setOpen(true)
	h.pump(h.conn("a"))
	ws.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		_, _, err := ws.ReadMessage()
		if err == nil {
			continue
		}
		if ne, ok := err.(net.Error); ok && ne.Timeout() {
			t.Fatal("cursor pongs alone kept the socket open")
		}
		break
	}
	if answered == 0 {
		t.Fatal("no cursor ping was sent")
	}
}

func TestOrdinaryPingsContinueWhileTheWindowIsShut(t *testing.T) {
	h := newCursorHub(t)
	h.pingEvery = 20 * time.Millisecond
	ws := h.join("a")
	enough := make(chan struct{})
	shut, ordinary := false, 0
	ws.SetPingHandler(func(data string) error {
		if data == cursorPing {
			shut = true // and never answered
		} else if data == "" && shut {
			if ordinary++; ordinary == 5 {
				close(enough)
			}
		}
		return nil
	})
	h.setOpen(true)
	h.pump(h.conn("a"))
	go func() {
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
			}
		}
	}()
	wait(t, enough, "ordinary pings after the window shut")
}

// The cursor ping is sent again until it is answered.
func TestCursorWindowReopensAfterALostAnswer(t *testing.T) {
	h := newCursorHub(t)
	ws := h.join("a")
	ignored := false
	ws.SetPingHandler(func(data string) error {
		if data == cursorPing && !ignored {
			ignored = true
			return nil
		}
		return ws.WriteControl(websocket.PongMessage, []byte(data), time.Now().Add(time.Second))
	})
	h.setOpen(true)
	c := h.conn("a")
	pad := strings.Repeat("x", 14<<10)
	for i := range 6 {
		h.submit(cursorEvent{conn: c, data: []byte(fmt.Sprintf(`{"userId":"a","x":%d,"y":0,"pad":%q}`, i, pad))})
		expectCursors(t, ws, fmt.Sprintf("a:%d", i))
	}
	if !ignored {
		t.Fatal("the window never closed")
	}
}

func TestUnreadCursorFrameIsNotRebuilt(t *testing.T) {
	h, room, conns := ownerHub(t, "a")
	for i := range 5 {
		h.storeCursor(cursorEvent{conn: conns[0], data: parseCursor("a", []byte(at(i)))})
		h.flushCursors(cursorTickEvent{sessionID: "board", room: room})
	}
	if got := shown(t, <-conns[0].cursors); got != "a:0" {
		t.Fatalf("the waiting frame became %q, want the first one untouched", got)
	}
	// Read, but the window is shut: still nothing is built until it opens.
	tick := func() { h.flushCursors(cursorTickEvent{sessionID: "board", room: room}) }
	tick()
	if len(conns[0].cursors) != 0 {
		t.Fatal("a frame was built for a connection whose window is shut")
	}
	conns[0].cursorBusy.Store(false)
	tick()
	if got := shown(t, <-conns[0].cursors); got != "a:4" {
		t.Fatalf("got %q once the window opened, want a:4", got)
	}
}

func TestCursorFramesAreCappedAndFair(t *testing.T) {
	users := make([]string, 30)
	for i := range users {
		users[i] = fmt.Sprint("m", i)
	}
	h, room, conns := ownerHub(t, users...)
	got := map[string]bool{}
	for i := range 6 { // 30 entries of about 2 KB, 7 to a frame
		for _, c := range conns { // everyone moves every tick, the last always last
			h.storeCursor(cursorEvent{conn: c, data: bulky(c.UserID, i)})
		}
		h.flushCursors(cursorTickEvent{sessionID: "board", room: room})
		frame := <-conns[0].cursors
		conns[0].cursorBusy.Store(false)
		if len(frame) > 16<<10 {
			t.Fatalf("a cursor frame is %d bytes", len(frame))
		}
		for _, c := range strings.Fields(shown(t, frame)) {
			user, _, _ := strings.Cut(c, ":")
			got[user] = true
		}
	}
	if len(got) != len(users) {
		t.Fatalf("only %d of %d people were ever sent", len(got), len(users))
	}
}

func TestRemovedConnectionSpendsNoCursorBudget(t *testing.T) {
	h, _, conns := ownerHub(t, "a")
	h.AllowCursor = func(string, string) bool { t.Error("a removed connection spent a token"); return false }
	conns[0].removed.Store(true)
	h.receiveCursor(conns[0], []byte(at(1)))
}

func TestGoneCursorsArePruned(t *testing.T) {
	h, room, conns := ownerHub(t, "a", "b")
	h.storeCursor(cursorEvent{conn: conns[0], data: parseCursor("a", []byte(at(1)))})
	h.flushCursors(cursorTickEvent{sessionID: "board", room: room})
	<-conns[1].cursors
	conns[1].cursorBusy.Store(false)
	delete(h.rooms["board"], conns[0])
	h.leaveCursors(conns[0], false)
	h.flushCursors(cursorTickEvent{sessionID: "board", room: room})
	if got := shown(t, <-conns[1].cursors); got != "a:gone" {
		t.Fatalf("got %q, want a:gone", got)
	}
	if len(room.entries) != 0 || room.timer != nil {
		t.Fatal("an entry everyone saw leave is still held")
	}
}

func TestCursorDeparturesSleepUntilReaderRecovers(t *testing.T) {
	h := newCursorHub(t)
	blocked, release := make(chan struct{}), make(chan struct{})
	h.onConn = func(c *Conn) {
		if c.UserID != "slow" {
			return
		}
		write := c.writeMessage
		c.writeMessage = func(kind int, data []byte) error {
			if bytes.Contains(data, []byte(`"x":1`)) {
				close(blocked)
				<-release
			}
			return write(kind, data)
		}
	}
	a, slow := h.join("a"), h.join("slow")
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	h.setOpen(true)
	h.send(a, at(1))
	wait(t, blocked, "an unread position")
	h.DisconnectSessionMember("board", "a", "bye")
	room := h.room()
	h.submit(cursorTickEvent{sessionID: "board", room: room})
	h.Connected("board")
	if room.timer != nil {
		t.Fatal("room is still ticking just for a blocked writer")
	}
	close(release)
	expectCursors(t, slow, "a:1")
	expectCursors(t, slow, "a:gone")
}

func TestCursorPingLeavesTimeForHeartbeat(t *testing.T) {
	h := newCursorHub(t)
	h.pingEvery = time.Second
	ws := h.join("a")
	h.setOpen(true)
	c := h.conn("a")
	pad := strings.Repeat("x", 14<<10)
	var heartbeat time.Time
	var got bool
	ws.SetPingHandler(func(data string) error {
		if data == "" {
			heartbeat = time.Now()
			h.Broadcast("board", []byte("after heartbeat"))
		} else if data == cursorPing {
			got = true
			if gap := time.Since(heartbeat); gap < 400*time.Millisecond {
				t.Errorf("cursor ping followed ordinary ping after %v", gap)
			}
		}
		return ws.WriteControl(websocket.PongMessage, []byte(data), time.Now().Add(time.Second))
	})
	// Trigger the third frame just after the next heartbeat.
	for i := range 4 {
		if i == 2 {
			ws.SetReadDeadline(time.Now().Add(5 * time.Second))
			if _, _, err := ws.ReadMessage(); err != nil || heartbeat.IsZero() {
				t.Fatalf("waiting for heartbeat: %v", err)
			}
		}
		h.submit(cursorEvent{conn: c, data: []byte(fmt.Sprintf(`{"userId":"a","x":%d,"y":0,"pad":%q}`, i, pad))})
		expectCursors(t, ws, fmt.Sprintf("a:%d", i))
	}
	if !got {
		t.Fatal("window reopened without a cursor ping")
	}
}

// One busy room at the 400 per second limit, 20 changed entries each tick.
// Measure the owner loop's frame assembly for all ready readers together.
func BenchmarkCursorFanout(b *testing.B) {
	for _, n := range []int{30, 100} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			room := cursorRoom{entries: make(map[string]*cursorEntry)}
			seen := make([]map[string]uint64, n)
			entries := make([]*cursorEntry, n)
			for i := range n {
				id := fmt.Sprintf("00000000-0000-4000-8000-%012d", i)
				entries[i] = &cursorEntry{data: parseCursor(id, []byte(at(i))), seq: 1}
				room.entries[id] = entries[i]
				seen[i] = make(map[string]uint64, n)
			}
			for _, reader := range seen {
				room.frame(reader)
			}
			b.ReportAllocs()
			var seq uint64 = 1
			var frame []byte
			start := 0
			for b.Loop() {
				seq++
				for offset := range 20 {
					entries[(start+offset)%n].seq = seq
				}
				start = (start + 20) % n
				for _, reader := range seen {
					frame = room.frame(reader)
					if frame == nil {
						b.Fatal("no cursor frame")
					}
				}
			}
			if bytes.Count(frame, []byte(`"userId"`)) != 20 {
				b.Fatal("frame lost updates")
			}
		})
	}
}

func TestSleepingDeparturesArePrunedOnFreezeOrDisconnect(t *testing.T) {
	for _, freeze := range []bool{true, false} {
		h, room, conns := ownerHub(t, "a", "b", "slow")
		a, b, slow := conns[0], conns[1], conns[2]
		tick := func() { h.flushCursors(cursorTickEvent{sessionID: "board", room: room}) }
		h.storeCursor(cursorEvent{conn: a, data: parseCursor("a", []byte(at(1)))})
		tick()
		<-b.cursors
		b.cursorBusy.Store(false)
		delete(h.rooms["board"], a)
		h.leaveCursors(a, false)
		tick()
		if room.timer != nil || len(room.entries) != 1 {
			t.Fatal("expected one sleeping departure")
		}
		if freeze {
			h.setCursorsOpen("board", false)
			h.resumeDepartures(slow)
			if len(slow.cursors) != 0 {
				t.Fatal("frozen board kept a queued cursor")
			}
		} else {
			delete(h.rooms["board"], slow)
			h.leaveCursors(slow, false)
			tick()
		}
		if len(room.entries) != 0 || room.timer != nil {
			t.Fatalf("freeze=%t: departure outlived its last reader", freeze)
		}
	}
}
