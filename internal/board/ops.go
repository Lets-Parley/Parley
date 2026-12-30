package board

import (
	"encoding/json"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf16"
)

const (
	maxOps       = 100
	maxElements  = 150
	maxPerAuthor = 50
	maxPerLink   = 75
	maxText      = 500
	maxProps     = 1 << 10
	maxCoord     = 100_000
	minSize      = 16
	maxSize      = 4_000

	// maxRows counts tombstones too. It must stay above maxElements, so that
	// there is always a tombstone to evict.
	maxRows = 300

	// A receipt is kept for the window, or until this many newer ones exist.
	receiptWindow = time.Hour
	maxReceipts   = 1000
)

var (
	uuidRE = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	zRE    = regexp.MustCompile(`^[0-9A-Za-z]{1,64}$`)

	colors = []string{"yellow", "orange", "red", "pink", "purple", "blue", "green", "gray"}

	// props is every type this version accepts, with the exact keys it
	// requires and the values each may take.
	props = map[string]map[string][]string{
		"note":    {"color": colors},
		"text":    {"size": {"s", "m", "l"}},
		"shape":   {"kind": {"rect", "ellipse", "diamond"}, "color": colors},
		"sticker": {"name": {"thumbs-up", "party", "laugh", "thinking", "heart"}},
		"section": {"color": colors},
		"arrow":   {"color": colors},
	}

	// opFields is what each op takes besides its id. Anything else is refused,
	// so a caller never believes a field did something.
	opFields = map[string][]string{
		"create":  {"type", "x", "y", "w", "h", "z", "text", "props", "parentId", "sourceId", "targetId"},
		"move":    {"x", "y", "parentId", "rev"},
		"resize":  {"x", "y", "w", "h", "rev"},
		"reorder": {"z", "rev"},
		"connect": {"sourceId", "targetId", "rev"},
		"text":    {"text", "rev"},
		"style":   {"props", "rev"},
		"delete":  {"rev", "geoRev", "textRev", "styleRev"},
		"restore": {"rev"},
	}
)

// Op is one change in a batch. Rev, where present, must equal the revision the
// op would advance: text_rev for text, style_rev for style, gen for delete and
// restore, and geo_rev for the rest. Text and restore require it. A delete may also name the other three,
// to be refused if anyone moved, edited or restyled the element.
type Op struct {
	Op    string          `json:"op"`
	ID    string          `json:"id"`
	Type  string          `json:"type,omitempty"`
	X     *float64        `json:"x,omitempty"`
	Y     *float64        `json:"y,omitempty"`
	W     *float64        `json:"w,omitempty"`
	H     *float64        `json:"h,omitempty"`
	Z     *string         `json:"z,omitempty"`
	Text  *string         `json:"text,omitempty"`
	Props json.RawMessage `json:"props,omitempty"`
	Rev   *int64          `json:"rev,omitempty"`

	// ParentID is the section an element belongs to; "" on a move ungroups it.
	ParentID *string `json:"parentId,omitempty"`
	SourceID *string `json:"sourceId,omitempty"`
	TargetID *string `json:"targetId,omitempty"`

	GeoRev   *int64 `json:"geoRev,omitempty"`
	TextRev  *int64 `json:"textRev,omitempty"`
	StyleRev *int64 `json:"styleRev,omitempty"`
}

// refusal is an answer the caller can act on. op is the index of the op that
// caused it, or -1 for the whole batch.
type refusal struct {
	status    int
	code, msg string
	op        int
}

func (r refusal) Error() string { return r.msg }

func invalid(op int) error {
	return refusal{http.StatusBadRequest, "invalid", "invalid whiteboard change", op}
}

func conflict(code, msg string, op int) error {
	return refusal{http.StatusConflict, code, msg, op}
}

func gone(op int) error { return conflict("gone", "that element is not on the board", op) }

func full(op int) error { return conflict("full", "there is no room for another element", op) }

func within(v *float64, low, high float64) bool { return v != nil && *v >= low && *v <= high }

func (o Op) valid() bool {
	pos := within(o.X, -maxCoord, maxCoord) && within(o.Y, -maxCoord, maxCoord)
	size := within(o.W, minSize, maxSize) && within(o.H, minSize, maxSize)
	z := o.Z != nil && zRE.MatchString(*o.Z)
	// UTF-16 units, as the browser counts them. Postgres text cannot hold NUL.
	text := o.Text != nil && len(utf16.Encode([]rune(*o.Text))) <= maxText && !strings.ContainsRune(*o.Text, 0)
	if !uuidRE.MatchString(o.ID) || len(o.Props) > maxProps {
		return false
	}
	for name, sent := range map[string]bool{
		"type": o.Type != "", "x": o.X != nil, "y": o.Y != nil, "w": o.W != nil, "h": o.H != nil, "z": o.Z != nil,
		"text": o.Text != nil, "props": len(o.Props) > 0, "rev": o.Rev != nil,
		"parentId": o.ParentID != nil, "sourceId": o.SourceID != nil, "targetId": o.TargetID != nil,
		"geoRev": o.GeoRev != nil, "textRev": o.TextRev != nil, "styleRev": o.StyleRev != nil,
	} {
		if sent && !slices.Contains(opFields[o.Op], name) {
			return false
		}
	}
	id := func(s *string) bool { return s != nil && uuidRE.MatchString(*s) }
	ends := id(o.SourceID) && id(o.TargetID)
	parent := o.ParentID == nil || *o.ParentID == "" || id(o.ParentID)
	switch o.Op {
	case "create":
		if !z || o.Text != nil && !text {
			return false
		}
		if o.Type == "arrow" { // drawn between its ends, so it has no place of its own
			return ends && o.X == nil && o.Y == nil && o.W == nil && o.H == nil && o.ParentID == nil
		}
		return pos && size && parent && o.SourceID == nil && o.TargetID == nil
	case "move":
		return pos && parent
	case "connect":
		return ends
	case "restore":
		return o.Rev != nil
	case "resize":
		return pos && size
	case "reorder":
		return z
	case "text":
		return text && o.Rev != nil
	case "style", "delete":
		return true
	}
	return false
}

// parseProps returns the document only if it has exactly the keys kind takes,
// each with a value from its fixed set.
func parseProps(kind string, raw json.RawMessage) (map[string]string, bool) {
	want, known := props[kind]
	var got map[string]string
	if !known || json.Unmarshal(raw, &got) != nil || len(got) != len(want) {
		return nil, false
	}
	for key, allowed := range want {
		if !slices.Contains(allowed, got[key]) {
			return nil, false
		}
	}
	return got, true
}

// canonical re-encodes a JSON document with sorted keys and no extra space, so
// that equal requests hash alike.
func canonical(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, err
	}
	return json.Marshal(v)
}

type actor struct {
	id, linkID  string
	facilitator bool
}

// draft is the board, tombstones included, with a batch's ops applied in order.
type draft struct {
	batch   string
	rows    map[string]*row
	touched []*row
	placed  map[string]bool // what the batch itself moves or resizes
	skipped []*row          // arrows a restore could not bring back with their element
}

func newDraft(batch string, rows []row, ops []Op) *draft {
	d := &draft{batch: batch, rows: make(map[string]*row, len(rows)), placed: map[string]bool{}}
	for _, o := range ops {
		if o.Op == "move" || o.Op == "resize" {
			d.placed[o.ID] = true
		}
	}
	for _, r := range rows {
		d.rows[r.ID] = &r
	}
	return d
}

func (d *draft) live(id string) bool { return d.rows[id] != nil && !d.rows[id].Deleted }

func (d *draft) apply(i int, o Op, by actor) error {
	switch o.Op {
	case "create":
		return d.create(i, o, by)
	case "restore":
		return d.restore(i, o, by)
	}
	e := d.rows[o.ID]
	again := e != nil && e.Deleted && e.settled && o.Op == "delete"
	if !d.live(o.ID) && !again {
		return gone(i)
	}
	rev, shared := &e.GeoRev, false
	switch o.Op {
	case "move", "reorder":
		shared = true
	case "text":
		rev = &e.TextRev
	case "style":
		rev = &e.StyleRev
	case "delete":
		rev = &e.Gen
	}
	// again needs no permission: this actor's batch already deleted the row.
	if !shared && !again && !by.facilitator && e.AuthorID != by.id {
		return conflict("forbidden", "only the author or the facilitator can do that", i)
	}
	stale := func(guard *int64, current int64) bool { return guard != nil && *guard != current }
	current := *rev
	if again {
		current-- // the caller saw it before this batch deleted it
	}
	if stale(o.Rev, current) || stale(o.GeoRev, e.GeoRev) || stale(o.TextRev, e.TextRev) || stale(o.StyleRev, e.StyleRev) {
		return conflict("stale", "that element has changed", i)
	}
	if (o.Op == "move" || o.Op == "resize") && e.Type == "arrow" || o.Op == "connect" && e.Type != "arrow" {
		return invalid(i)
	}
	switch o.Op {
	case "move":
		if o.ParentID != nil {
			e.ParentID = *o.ParentID
			if err := d.related(i, e); err != nil {
				return err
			}
		}
		if e.Type == "section" {
			if err := d.shift(i, e, *o.X-e.X, *o.Y-e.Y); err != nil {
				return err
			}
		}
		e.X, e.Y = *o.X, *o.Y
	case "resize":
		e.X, e.Y, e.W, e.H = *o.X, *o.Y, *o.W, *o.H
	case "reorder":
		e.Z = *o.Z
	case "connect":
		e.SourceID, e.TargetID = *o.SourceID, *o.TargetID
		if err := d.related(i, e); err != nil {
			return err
		}
	case "text":
		if e.Type == "sticker" {
			return invalid(i)
		}
		e.Text = *o.Text
	case "style":
		p, ok := parseProps(e.Type, o.Props)
		if !ok {
			return invalid(i)
		}
		e.Props = p
	case "delete":
		if !again {
			d.delete(e, by)
		}
		return nil
	}
	*rev++
	d.touch(e)
	return nil
}

// shift moves everything in a section by the distance the section moved, except
// what the batch gives a position of its own.
func (d *draft) shift(i int, section *row, dx, dy float64) error {
	if dx == 0 && dy == 0 {
		return nil
	}
	for _, e := range d.sorted() {
		if e.Deleted || e.ParentID != section.ID || d.placed[e.ID] {
			continue
		}
		e.X += dx
		e.Y += dy
		if !within(&e.X, -maxCoord, maxCoord) || !within(&e.Y, -maxCoord, maxCoord) {
			return invalid(i)
		}
		e.GeoRev++
		d.touch(e)
	}
	return nil
}

// related checks that an arrow joins two different live elements that are not
// arrows, and that a parent is a live section. Sections do not nest.
func (d *draft) related(i int, e *row) error {
	if e.Type == "arrow" {
		if e.SourceID == e.TargetID {
			return invalid(i)
		}
		for _, end := range []string{e.SourceID, e.TargetID} {
			if !d.live(end) {
				return gone(i)
			}
			if d.rows[end].Type == "arrow" {
				return invalid(i)
			}
		}
	}
	if e.ParentID != "" {
		if !d.live(e.ParentID) {
			return gone(i)
		}
		if e.Type == "section" || d.rows[e.ParentID].Type != "section" {
			return invalid(i)
		}
	}
	return nil
}

func (d *draft) create(i int, o Op, by actor) error {
	p, ok := parseProps(o.Type, o.Props)
	or := func(s *string) string {
		if s == nil {
			return ""
		}
		return *s
	}
	if !ok || o.Type == "sticker" && or(o.Text) != "" {
		return invalid(i)
	}
	if d.live(o.ID) {
		return conflict("stale", "that element already exists", i)
	}
	if d.rows[o.ID] != nil {
		return gone(i)
	}
	e := &row{LinkID: by.linkID, Element: Element{
		ID: o.ID, Type: o.Type, AuthorID: by.id, Z: *o.Z, Text: or(o.Text), Props: p,
		ParentID: or(o.ParentID), SourceID: or(o.SourceID), TargetID: or(o.TargetID),
		GeoRev: 1, TextRev: 1, StyleRev: 1, Gen: 1,
	}}
	if o.Type != "arrow" {
		e.X, e.Y, e.W, e.H = *o.X, *o.Y, *o.W, *o.H
	}
	if err := d.related(i, e); err != nil {
		return err
	}
	if d.full(e) {
		return full(i)
	}
	d.rows[e.ID] = e
	d.touch(e)
	return nil
}

// full reports whether e has no room beside the live elements, counted against
// e's own author and link whoever is adding it.
func (d *draft) full(e *row) bool {
	var live, author, link int
	for _, other := range d.rows {
		if other.Deleted {
			continue
		}
		live++
		if other.AuthorID == e.AuthorID {
			author++
		}
		if e.LinkID != "" && other.LinkID == e.LinkID {
			link++
		}
	}
	return live >= maxElements || author >= maxPerAuthor || link >= maxPerLink
}

// sorted returns every row in a stable order, so a receipt does not depend on
// map order.
func (d *draft) sorted() []*row {
	return slices.SortedFunc(maps.Values(d.rows), func(a, b *row) int { return strings.Compare(a.ID, b.ID) })
}

func (e *row) attached(id string) bool { return e.SourceID == id || e.TargetID == id }

// delete tombstones e and the arrows attached to it, and ungroups its children.
func (d *draft) delete(e *row, by actor) {
	for _, other := range d.sorted() {
		switch {
		case other == e, !other.Deleted && other.attached(e.ID):
			other.Deleted, other.DeletedBy, other.DeletedBatch = true, by.id, d.batch
			other.settled = true
			other.Gen++
			d.touch(other)
		case !other.Deleted && other.ParentID == e.ID:
			other.ParentID = ""
			other.GeoRev++
			d.touch(other)
		}
	}
}

// restore brings back a tombstone, and the arrows the same person's batch
// deleted that are attached to it.
func (d *draft) restore(i int, o Op, by actor) error {
	e := d.rows[o.ID]
	switch {
	case e == nil || e.Expired:
		return gone(i)
	case !by.facilitator && (e.AuthorID != by.id || e.Deleted && e.DeletedBy != by.id):
		return conflict("forbidden", "only the author who deleted it or the facilitator can do that", i)
	case !e.Deleted && e.settled && *o.Rev == e.Gen-1:
		return nil // an earlier op in the batch brought it back
	case !e.Deleted:
		return conflict("stale", "that element is already on the board", i)
	case *o.Rev != e.Gen:
		return conflict("stale", "that element has changed", i)
	case d.full(e):
		return full(i)
	}
	if e.ParentID != "" && d.related(i, e) != nil {
		e.ParentID = "" // its section went in the meantime
		e.GeoRev++
	}
	if err := d.related(i, e); err != nil {
		return err
	}
	batch, deleter := e.DeletedBatch, e.DeletedBy
	d.revive(e)
	for _, a := range d.sorted() {
		if !a.Deleted || a.Expired || a.DeletedBatch != batch || a.DeletedBy != deleter || !a.attached(e.ID) {
			continue
		}
		if d.related(i, a) != nil || d.full(a) {
			d.skipped = append(d.skipped, a)
			continue
		}
		d.revive(a)
	}
	return nil
}

func (d *draft) revive(e *row) {
	e.Deleted, e.DeletedBy, e.DeletedBatch = false, "", ""
	e.settled = true
	e.Gen++
	d.touch(e)
}

func (d *draft) touch(e *row) {
	if !slices.Contains(d.touched, e) {
		d.touched = append(d.touched, e)
	}
}
