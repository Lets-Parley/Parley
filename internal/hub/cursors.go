package hub

import (
	"bytes"
	"encoding/json"
	"io"
	"regexp"
	"sync/atomic"
	"time"
)

const (
	cursorTick = 50 * time.Millisecond
	// maxCursorCoord bounds every number in a cursor frame.
	maxCursorCoord = 200_000
	maxDragIDs     = 50
	// cursorWindow is how many bytes of cursor frames a client may be sent
	// before it answers a ping. It keeps a stalled client's socket buffer free,
	// so a cursor write cannot block until the write deadline drops the client.
	cursorWindow = 32 << 10
	// cursorPing marks the ping whose pong opens the window again.
	cursorPing = "cursors"
)

// cursorTTL is how long a cursor stays without a new frame. Overridden in tests.
var cursorTTL = 10 * time.Second

var cursorID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

type cursorBox struct {
	X *float64 `json:"x"`
	Y *float64 `json:"y"`
	W *float64 `json:"w"`
	H *float64 `json:"h"`
}

type cursorDrag struct {
	IDs []string   `json:"ids,omitempty"`
	Box *cursorBox `json:"box,omitempty"`
	DX  *float64   `json:"dx"`
	DY  *float64   `json:"dy"`
}

type cursor struct {
	X    *float64    `json:"x"`
	Y    *float64    `json:"y"`
	Drag *cursorDrag `json:"drag,omitempty"`
}

func cursorNumbers(low float64, numbers ...*float64) bool {
	for _, n := range numbers {
		if n == nil || *n < low || *n > maxCursorCoord {
			return false
		}
	}
	return true
}

func (c *cursor) valid() bool {
	if c == nil || !cursorNumbers(-maxCursorCoord, c.X, c.Y) {
		return false
	}
	d := c.Drag
	if d == nil {
		return true
	}
	if !cursorNumbers(-maxCursorCoord, d.DX, d.DY) || (d.Box == nil) == (len(d.IDs) == 0) || len(d.IDs) > maxDragIDs {
		return false
	}
	for _, id := range d.IDs {
		if !cursorID.MatchString(id) {
			return false
		}
	}
	return d.Box == nil || cursorNumbers(-maxCursorCoord, d.Box.X, d.Box.Y) && cursorNumbers(0, d.Box.W, d.Box.H)
}

// parseCursor reads one {"cursor": ...} frame and returns the entry the room is
// sent for it, stamped with the connection's user. Nil means refused.
func parseCursor(userID string, msg []byte) []byte {
	var in struct {
		Cursor *cursor `json:"cursor"`
	}
	dec := json.NewDecoder(bytes.NewReader(msg))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || !in.Cursor.valid() {
		return nil
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil
	}
	return marshalCursor(userID, in.Cursor, false)
}

func marshalCursor(userID string, c *cursor, gone bool) []byte {
	data, err := json.Marshal(struct {
		UserID string `json:"userId"`
		*cursor
		Gone bool `json:"gone,omitempty"`
	}{userID, c, gone})
	if err != nil {
		return nil
	}
	return data
}

// cursorRoom holds the latest cursor of each person in one board room. The
// owner loop owns every field but open, which read pumps check first. A room
// starts closed. The snapshot every join triggers opens it, so admission never
// rests on a snapshot built before the connection was registered.
type cursorRoom struct {
	open    atomic.Bool
	entries map[string]*cursorEntry
	seq     uint64
	timer   *time.Timer // nil unless a tick is due
}

type cursorEntry struct {
	conn *Conn
	data []byte
	seq  uint64 // the room's seq when data last changed
	at   time.Time
	gone bool // kept so that a client which fell behind still learns of it
}

type cursorEvent struct {
	conn *Conn
	data []byte
}

type cursorTickEvent struct {
	sessionID string
	room      *cursorRoom
}

// receiveCursor admits one inbound frame. It runs on the connection's read pump
// and touches no database. A frame that may not be sent is dropped unparsed.
func (h *Hub) receiveCursor(c *Conn, msg []byte) {
	// broadcastReady comes first: it follows acceptance, the membership check
	// and the initial frame, and c.cursorRoom is set before it.
	if !c.broadcastReady.Load() || c.cursorRoom == nil || !c.cursorRoom.open.Load() {
		return
	}
	if h.AllowCursor != nil && !h.AllowCursor(c.SessionID, c.UserID) {
		return
	}
	if data := parseCursor(c.UserID, msg); data != nil {
		h.submitContext(c.ctx, cursorEvent{conn: c, data: data})
	}
}

// storeCursor keeps a frame as its sender's latest. The room may have closed, or
// the sender left, since the read pump let it through.
func (h *Hub) storeCursor(e cursorEvent) {
	room := e.conn.cursorRoom
	if !h.registered(e.conn) || !room.open.Load() {
		return
	}
	entry := room.entries[e.conn.UserID]
	if entry == nil {
		entry = &cursorEntry{}
		room.entries[e.conn.UserID] = entry
	}
	entry.conn, entry.at = e.conn, time.Now()
	if !bytes.Equal(entry.data, e.data) {
		room.seq++
		entry.data, entry.seq, entry.gone = e.data, room.seq, false
	}
	if room.timer == nil {
		h.armCursorTick(e.conn.SessionID, room)
	}
}

func (h *Hub) armCursorTick(sessionID string, room *cursorRoom) {
	room.timer = time.AfterFunc(cursorTick, func() {
		h.submit(cursorTickEvent{sessionID: sessionID, room: room})
	})
}

func (r *cursorRoom) stop() {
	if r.timer != nil {
		r.timer.Stop()
		r.timer = nil
	}
}

func (r *cursorRoom) clear(userID string) {
	r.seq++
	r.entries[userID] = &cursorEntry{data: marshalCursor(userID, nil, true), seq: r.seq, gone: true}
}

// flushCursors gives each connection the entries that changed since the last
// frame it was sent. A frame still in the slot is taken back and folded in.
func (h *Hub) flushCursors(e cursorTickEvent) {
	room := e.room
	if room.timer == nil {
		return
	}
	room.stop()
	live := false
	for userID, entry := range room.entries {
		if !entry.gone && time.Since(entry.at) >= cursorTTL {
			room.clear(userID)
		} else if !entry.gone {
			live = true
		}
	}
	frames := map[uint64][]byte{}
	for c := range h.rooms[e.sessionID] {
		if !c.broadcastReady.Load() || c.cursorSent == room.seq {
			continue
		}
		since := c.cursorSent
		select {
		case <-c.cursors:
			since = c.cursorFrom
		default:
		}
		frame, built := frames[since]
		if !built {
			frame = room.frame(since)
			frames[since] = frame
		}
		c.cursorFrom, c.cursorSent = since, room.seq
		if frame != nil {
			c.cursors <- frame // empty: only this loop fills it
		}
	}
	if live {
		h.armCursorTick(e.sessionID, room)
	}
}

func (r *cursorRoom) frame(since uint64) []byte {
	var parts [][]byte
	for _, entry := range r.entries {
		// A connection that was never sent a cursor has none to take down.
		if entry.seq > since && !(entry.gone && since == 0) {
			parts = append(parts, entry.data)
		}
	}
	if parts == nil {
		return nil
	}
	return append(append([]byte(`{"cursors":[`), bytes.Join(parts, []byte(","))...), "]}"...)
}

// setCursorsOpen applies the state a snapshot is about to announce. Closing
// drops every entry and unsent frame first, so no cursor follows that snapshot.
func (h *Hub) setCursorsOpen(sessionID string, open bool) {
	v, ok := h.cursorRooms.Load(sessionID)
	if !ok {
		return
	}
	room := v.(*cursorRoom)
	room.open.Store(open)
	if open {
		return
	}
	room.stop()
	clear(room.entries)
	for c := range h.rooms[sessionID] {
		select {
		case <-c.cursors:
		default:
		}
	}
}

// joinCursors gives a newly registered connection its room's cursors.
func (h *Hub) joinCursors(c *Conn) {
	v, _ := h.cursorRooms.LoadOrStore(c.SessionID, &cursorRoom{entries: map[string]*cursorEntry{}})
	c.cursorRoom = v.(*cursorRoom)
}

// leaveCursors clears the cursor a removed connection was showing, and stops the
// room's tick with its last connection.
func (h *Hub) leaveCursors(c *Conn, last bool) {
	room := c.cursorRoom
	if room == nil {
		return
	}
	if last {
		room.stop()
		h.cursorRooms.Delete(c.SessionID)
	} else if entry := room.entries[c.UserID]; entry != nil && entry.conn == c {
		room.clear(c.UserID)
	}
}
