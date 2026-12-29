package board

import (
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strings"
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
	}
)

// Op is one change in a batch. Rev, where present, must equal the revision the
// op would advance: text_rev for text, style_rev for style, gen for delete and
// geo_rev for the rest. Text requires it. A delete may also name the other three,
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
	if o.Op != "delete" && (o.GeoRev != nil || o.TextRev != nil || o.StyleRev != nil) {
		return false
	}
	switch o.Op {
	case "create":
		return pos && size && z && (o.Text == nil || text)
	case "move":
		return pos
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

// change is a row of the draft. op is the op that created it, if one did.
type change struct {
	row
	op      int
	deleted bool
}

// draft is the live board with a batch's ops applied in order.
type draft struct {
	live    map[string]*change
	touched []*change
}

func newDraft(rows []row) *draft {
	d := &draft{live: make(map[string]*change, len(rows))}
	for _, r := range rows {
		d.live[r.ID] = &change{row: r}
	}
	return d
}

func (d *draft) apply(i int, o Op, by actor) error {
	if o.Op == "create" {
		return d.create(i, o, by)
	}
	e, ok := d.live[o.ID]
	if !ok {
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
	if !shared && !by.facilitator && e.AuthorID != by.id {
		return conflict("forbidden", "only the author or the facilitator can do that", i)
	}
	stale := func(guard *int64, current int64) bool { return guard != nil && *guard != current }
	if stale(o.Rev, *rev) || stale(o.GeoRev, e.GeoRev) || stale(o.TextRev, e.TextRev) || stale(o.StyleRev, e.StyleRev) {
		return conflict("stale", "that element has changed", i)
	}
	switch o.Op {
	case "move":
		e.X, e.Y = *o.X, *o.Y
	case "resize":
		e.X, e.Y, e.W, e.H = *o.X, *o.Y, *o.W, *o.H
	case "reorder":
		e.Z = *o.Z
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
		e.deleted = true
		delete(d.live, e.ID)
	}
	*rev++
	d.touch(e)
	return nil
}

func (d *draft) create(i int, o Op, by actor) error {
	p, ok := parseProps(o.Type, o.Props)
	text := ""
	if o.Text != nil {
		text = *o.Text
	}
	if !ok || o.Type == "sticker" && text != "" {
		return invalid(i)
	}
	if _, taken := d.live[o.ID]; taken {
		return conflict("stale", "that element already exists", i)
	}
	var mine, link int
	for _, e := range d.live {
		if e.AuthorID == by.id {
			mine++
		}
		if by.linkID != "" && e.LinkID == by.linkID {
			link++
		}
	}
	if len(d.live) >= maxElements || mine >= maxPerAuthor || link >= maxPerLink {
		return conflict("full", "there is no room for another element", i)
	}
	e := &change{op: i, row: row{LinkID: by.linkID, Element: Element{
		ID: o.ID, Type: o.Type, AuthorID: by.id, X: *o.X, Y: *o.Y, W: *o.W, H: *o.H, Z: *o.Z,
		Text: text, Props: p, GeoRev: 1, TextRev: 1, StyleRev: 1, Gen: 1,
	}}}
	d.live[e.ID] = e
	d.touch(e)
	return nil
}

func (d *draft) touch(e *change) {
	if !slices.Contains(d.touched, e) {
		d.touched = append(d.touched, e)
	}
}
