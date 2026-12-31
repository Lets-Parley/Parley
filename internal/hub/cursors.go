package hub

import (
	"bytes"
	"cmp"
	"encoding/json"
	"io"
	"regexp"
	"slices"
	"sync/atomic"
	"time"
)

const (
	cursorTick = 50 * time.Millisecond
	// maxCursorCoord bounds every number in a cursor frame.
	maxCursorCoord = 200_000
	maxDragIDs     = 50
	// cursorTTL is how long a cursor stays without a new frame.
	cursorTTL = 10 * time.Second
	// maxCursorFrame bounds one cursor frame. Entries that do not fit wait for a
	// later tick.
	maxCursorFrame = 16 << 10
	// cursorWindow is how many bytes of cursor frames a client may be sent
	// before it has to answer a ping. With maxCursorFrame it keeps what a
	// stalled client has not acknowledged under 48 KiB. A write blocks, and can
	// meet the write deadline, only if the socket buffers cannot hold that much
	// on top of the room frames already in them.
	// ponytail: cursor pings are not numbered, so a second answer to a repeated
	// ping can open the next window early. Number them if that ever matters.
	cursorWindow = 32 << 10
	// cursorPing marks the ping whose pong opens the window again.
	cursorPing = "cursors"
	// cursorPingEvery is how often that ping is repeated while unanswered.
	cursorPingEvery = 2 * time.Second
)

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
// starts closed and follows each snapshot the hub is given. One already being
// built when the room is created can open it on an older state; the snapshot of
// whatever changed since comes after it and closes the room again.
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
	gone bool // kept until every connection shown the cursor has been told
}

type cursorEvent struct {
	conn *Conn
	data []byte
}

type cursorReadyEvent struct{ conn *Conn }

// cursorReady runs on the writer. Only a room waiting solely on stalled
// writers needs a wake-up, all other changes already have a tick scheduled.
func (h *Hub) cursorReady(c *Conn) {
	c.cursorBusy.Store(false)
	if c.cursorWake.Swap(false) {
		h.submitContext(c.ctx, cursorReadyEvent{c})
	}
}

func (h *Hub) resumeDepartures(c *Conn) {
	room := c.cursorRoom
	if room.timer == nil && len(room.entries) > 0 {
		h.armCursorTick(c.SessionID, room)
	}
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
	if c.removed.Load() {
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

// flushCursors gives each connection that can take a frame the entries that
// changed since it was last sent them. A connection that cannot, because its
// slot is unread or its window is shut, costs nothing here and catches up later.
func (h *Hub) flushCursors(e cursorTickEvent) {
	room := e.room
	if room.timer == nil {
		return
	}
	room.stop()
	for userID, entry := range room.entries {
		if !entry.gone && time.Since(entry.at) >= cursorTTL {
			room.clear(userID)
		}
	}
	conns := h.rooms[e.sessionID]
	for c := range conns {
		if !c.broadcastReady.Load() || c.cursorBusy.Load() {
			continue
		}
		if frame := room.frame(c.cursorSeen); frame != nil {
			c.cursorBusy.Store(true)
			c.cursors <- frame // empty: cursorBusy was clear
		}
	}
	live := false
	for userID, entry := range room.entries {
		if !entry.gone {
			live = true
		} else if !shownTo(conns, userID) {
			delete(room.entries, userID)
		}
	}
	if live {
		h.armCursorTick(e.sessionID, room)
		return
	}
	if len(room.entries) == 0 {
		return
	}
	for c := range conns {
		if len(c.cursorSeen) == 0 {
			continue
		}
		// Subscribe before checking busy so a concurrent writer cannot
		// reopen its window without either side scheduling a tick.
		c.cursorWake.Store(true)
		if !c.cursorBusy.Load() {
			c.cursorWake.Store(false)
			h.armCursorTick(e.sessionID, room)
			return
		}
	}
}

func shownTo(conns map[*Conn]struct{}, userID string) bool {
	for c := range conns {
		if _, ok := c.cursorSeen[userID]; ok {
			return true
		}
	}
	return false
}

// frame builds the next frame for a connection that has seen these entries, and
// records what it carries. When everything does not fit, the people it has gone
// longest without go first, so constant movers cannot starve anyone.
func (r *cursorRoom) frame(seen map[string]uint64) []byte {
	var due []string
	for userID, entry := range r.entries {
		// Someone this connection was never shown needs no taking down.
		if last, ok := seen[userID]; entry.seq > last && (ok || !entry.gone) {
			due = append(due, userID)
		}
	}
	if due == nil {
		return nil
	}
	slices.SortFunc(due, func(a, b string) int { return cmp.Compare(seen[a], seen[b]) })
	frame := []byte(`{"cursors":[`)
	for i, userID := range due {
		entry := r.entries[userID]
		if i > 0 {
			if len(frame)+len(entry.data)+len(",]}") > maxCursorFrame {
				break
			}
			frame = append(frame, ',')
		}
		frame = append(frame, entry.data...)
		if entry.gone {
			delete(seen, userID)
		} else {
			seen[userID] = entry.seq
		}
	}
	return append(frame, "]}"...)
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
		clear(c.cursorSeen)
		c.cursorWake.Store(false)
		select {
		case <-c.cursors:
			c.cursorBusy.Store(false)
		default:
		}
	}
}

// joinCursors gives a newly registered connection its room's cursors.
func (h *Hub) joinCursors(c *Conn) {
	v, _ := h.cursorRooms.LoadOrStore(c.SessionID, &cursorRoom{entries: map[string]*cursorEntry{}})
	c.cursorRoom = v.(*cursorRoom)
	c.cursorSeen = map[string]uint64{}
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
	} else {
		if entry := room.entries[c.UserID]; entry != nil && entry.conn == c {
			room.clear(c.UserID)
		}
		// This may be the last reader still owed a departure.
		h.resumeDepartures(c)
	}
}
