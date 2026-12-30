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

func (h *cursorHub) setOpen(open bool) {
	h.t.Helper()
	msg := []byte(fmt.Sprintf(`{"open":%t}`, open))
	if !h.OfferRoomState(h.t.Context(), "board", msg, msg) {
		h.t.Fatal("room state refused")
	}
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

func TestUnsentCursorFramesMerge(t *testing.T) {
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
	expect(slow, "a:1 b:2")
	tick()
	expect(slow, "")

	// Expiry clears an entry, tells the room once, and ends the tick.
	room.entries["a"].at = time.Now().Add(-cursorTTL)
	room.entries["b"].at = time.Now().Add(-cursorTTL)
	tick()
	expect(a, "a:gone b:gone")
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
	h.leaveCursors(h2, false)
	tick()
	expect(slow, "a:4")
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
	for _, want := range []string{`{"open":true}`, "first", "room", "room", "room", "room", "room", `{"cursors":[{"userId":"a","x":159,"y":2}]}`} {
		if _, got, err := ws.ReadMessage(); err != nil || string(got) != want {
			t.Fatalf("got %s (%v), want %s", got, err, want)
		}
	}
}

// The client reads nothing for longer than the write deadline while its room
// produces far more cursor traffic than the sockets can hold.
func TestStalledReaderSurvivesCursorTraffic(t *testing.T) {
	h := newCursorHub(t)
	h.onConn = func(c *Conn) {
		if err := c.ws.NetConn().(*net.TCPConn).SetWriteBuffer(64 << 10); err != nil {
			t.Error(err)
		}
	}
	ws := h.join("a")
	h.setOpen(true)
	c := h.conn("a")
	pad := strings.Repeat("x", 24<<10)
	tick := time.NewTicker(cursorTick)
	defer tick.Stop()
	const roomFrames = 10
	total := int((writeDeadline + 2*time.Second) / cursorTick)
	for i := range total {
		h.submit(cursorEvent{conn: c, data: []byte(fmt.Sprintf(`{"userId":"a","x":%d,"y":0,"pad":%q}`, i, pad))})
		if i%(total/roomFrames) == 0 {
			h.Broadcast("board", []byte("room"))
		}
		<-tick.C
	}
	if !slices.Contains(h.Connected("board"), "a") {
		t.Fatal("cursor traffic disconnected a stalled reader")
	}
	// Reading again catches up: every room frame, then the latest cursor.
	ws.SetReadDeadline(time.Now().Add(10 * time.Second))
	rooms := 0
	for last := ""; rooms < roomFrames || last != fmt.Sprintf("a:%d", total-1); {
		_, msg, err := ws.ReadMessage()
		if err != nil {
			t.Fatalf("after %d room frames, last cursor %q: %v", rooms, last, err)
		}
		if string(msg) == "room" {
			rooms++
		} else if bytes.HasPrefix(msg, []byte(`{"cursors"`)) {
			last = shown(t, msg)
		}
	}
}
