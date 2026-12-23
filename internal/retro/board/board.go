// Package board implements the native retrospective's persisted document and room actions.
package board

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
)

var (
	ErrInvalid   = errors.New("invalid")
	ErrForbidden = errors.New("forbidden")
	ErrConflict  = errors.New("conflict")
	ErrNotFound  = errors.New("not-found")
	ErrRevealed  = errors.New("authors-revealed")
)

const (
	maxCards                 = 120
	maxCardsPerAuthor        = 30
	maxText                  = 500
	maxGroups                = 40
	maxGroupTitle            = 80
	maxGrouping              = 50
	maxVotes                 = 1000
	maxStamps                = 300
	maxStampsPerCard         = 12
	maxPersonalStampsPerCard = 3
	maxPersonalStamps        = 60
	maxActions               = 30
	maxOwner                 = 64
	maxSources               = 12
)

type Board struct {
	Revealed    bool         `json:"-"`
	Stage       int          `json:"stage"`
	Timer       *Timer       `json:"timer"`
	TimerRev    int          `json:"timerRev"`
	NextID      int          `json:"nextId"`
	Columns     []Column     `json:"columns"`
	Cards       []Card       `json:"cards"`
	Groups      []Group      `json:"groups"`
	Stamps      []Stamp      `json:"stamps"`
	ActionItems []ActionItem `json:"actionItems"`
	FollowUps   []FollowUp   `json:"followUps,omitempty"`
}

type Column struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type Group struct {
	ID       string `json:"id"`
	ColumnID string `json:"columnId"`
	Title    string `json:"title"`
}

type Card struct {
	ID       string         `json:"id"`
	ColumnID string         `json:"columnId"`
	GroupID  string         `json:"groupId,omitempty"`
	Text     string         `json:"text"`
	AuthorID string         `json:"authorId"`
	Edited   bool           `json:"edited,omitempty"`
	Votes    map[string]int `json:"votes"`
}

type Stamp struct {
	StampView
	By string `json:"by"`
}

type Timer struct {
	Mode        string `json:"mode"`
	DurationMS  int64  `json:"durationMs"`
	EndsAt      int64  `json:"endsAt"`
	RemainingMS int64  `json:"remainingMs"`
}

func New() *Board {
	return &Board{
		NextID: 1,
		Columns: []Column{
			{"went-well", "Went well"},
			{"to-improve", "To improve"},
			{"puzzles", "Puzzles"},
		},
		Cards: []Card{}, Groups: []Group{}, Stamps: []Stamp{}, ActionItems: []ActionItem{},
	}
}

func (b *Board) takeID(prefix string) string {
	id := prefix + strconv.Itoa(b.NextID)
	b.NextID++
	return id
}

func Actions() []string {
	return []string{
		"add-card", "delete-card", "edit-card", "moderate-card", "group-cards",
		"vote", "reveal", "conceal", "set-stage", "timer",
		"move-card", "move-group", "order-by-votes",
		"stamp", "move-stamp", "remove-stamp", "moderate-stamp",
		"add-action", "set-owner", "delete-action", "link-action", "set-action-done", "set-follow-up",
	}
}

func FacilitatorOnly(action string) bool {
	switch action {
	case "moderate-card", "reveal", "conceal", "set-stage", "timer", "order-by-votes", "moderate-stamp":
		return true
	}
	return false
}

// A move can omit groupId to keep the group or send null to leave it.
// Only an omitted vote defaults to up.
type optionalString struct {
	Present bool
	Null    bool
	Value   string
}

func (v *optionalString) UnmarshalJSON(data []byte) error {
	v.Present = true
	v.Null = string(data) == "null"
	v.Value = ""
	return json.Unmarshal(data, &v.Value)
}

type fields struct {
	CardID     string         `json:"cardId"`
	ColumnID   optionalString `json:"columnId"`
	GroupID    optionalString `json:"groupId"`
	BeforeID   string         `json:"beforeId"`
	ActionID   string         `json:"actionId"`
	StampID    string         `json:"stampId"`
	SourceID   string         `json:"sourceId"`
	CardIDs    []string       `json:"cardIds"`
	SourceIDs  []string       `json:"sourceIds"`
	Text       string         `json:"text"`
	Owner      string         `json:"owner"`
	Title      string         `json:"title"`
	Status     string         `json:"status"`
	Vote       optionalString `json:"value"`
	Kind       string         `json:"kind"`
	Op         string         `json:"op"`
	Stage      *int           `json:"stage"`
	DurationMS int64          `json:"durationMs"`
	X          *float64       `json:"x"`
	Y          *float64       `json:"y"`
	Rot        float64        `json:"rot"`
	Remove     bool           `json:"remove"`
	Linked     *bool          `json:"linked"`
	Done       *bool          `json:"done"`
	// AuthorsHidden says the writer still saw authors as hidden.
	AuthorsHidden bool `json:"authorsHidden"`
}

func clean(s string, limit int, optional bool) (string, error) {
	s = strings.Map(func(r rune) rune {
		if (r < 32 && r != '\t' && r != '\n') || r == 127 {
			return -1
		}
		return r
	}, s)
	s = strings.TrimFunc(s, func(r rune) bool { return r == '\ufeff' || r != '\u0085' && unicode.IsSpace(r) })
	if s == "" && !optional || len(utf16.Encode([]rune(s))) > limit {
		return "", ErrInvalid
	}
	return s, nil
}

var userID = regexp.MustCompile("(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

func owner(v string) (string, error) {
	name, err := clean(v, maxOwner, true)
	if userID.MatchString(name) {
		return "", ErrInvalid
	}
	return name, err
}

// encoding/json replaces lone surrogates with U+FFFD. Mark them as controls
// for clean to drop, preserving escaped backslashes, pairs and typed U+FFFD.
var surrogateEscape = regexp.MustCompile(`(?i)\\\\|\\ud[89ab][0-9a-f]{2}\\ud[c-f][0-9a-f]{2}|\\ud[8-f][0-9a-f]{2}`)

func markSurrogates(body []byte) []byte {
	if !bytes.Contains(body, []byte("\\u")) {
		return body
	}
	return surrogateEscape.ReplaceAllFunc(body, func(escape []byte) []byte {
		if len(escape) == 6 {
			return []byte("\\u0000")
		}
		return escape
	})
}

// Apply runs after the caller checks room access, facilitator status and history access.
// Only the host supplies the clock and the predecessor's open actions.
func (b *Board) Apply(action, user string, body json.RawMessage, now time.Time, offered []FollowUp) error {
	if user == "" {
		return ErrForbidden
	}
	var f fields
	if len(body) > 0 && json.Unmarshal(markSurrogates(body), &f) != nil {
		return ErrInvalid
	}
	switch action {
	case "add-card":
		return b.addCard(user, f)
	case "delete-card", "moderate-card", "edit-card", "vote", "move-card", "stamp":
		for i := range b.Cards {
			if b.Cards[i].ID == f.CardID {
				return b.changeCard(i, action, user, f)
			}
		}
		return ErrNotFound
	case "group-cards":
		return b.groupCards(f)
	case "move-group":
		return b.moveGroup(f)
	case "order-by-votes":
		return b.orderByVotes(f.ColumnID.Value)
	case "move-stamp", "remove-stamp", "moderate-stamp":
		return b.changeStamp(action, user, f)
	case "reveal", "conceal":
		b.Revealed = action == "reveal"
	case "set-stage":
		stage := f.Stage
		if stage == nil || *stage < 0 || *stage >= 4 {
			return ErrInvalid
		}
		b.Stage = *stage
		b.Timer = nil
		b.TimerRev++
	case "timer":
		return b.changeTimer(f, now.UnixMilli())
	case "add-action":
		return b.addAction(f)
	case "set-owner", "delete-action", "link-action", "set-action-done":
		return b.changeAction(action, f)
	case "set-follow-up":
		return b.answer(f, offered)
	default:
		return ErrInvalid
	}
	return nil
}

func (t Timer) remaining(now int64) int64 {
	if t.Mode == "running" {
		return max(0, t.EndsAt-now)
	}
	return t.RemainingMS
}

func (b *Board) changeTimer(f fields, now int64) error {
	const maxMS = 3 * 60 * 60 * 1000
	t := b.Timer
	switch op := f.Op; op {
	case "start":
		ms := f.DurationMS
		if ms < 10000 || ms > maxMS {
			return ErrInvalid
		}
		b.Timer = &Timer{Mode: "running", DurationMS: ms, EndsAt: now + ms, RemainingMS: ms}
	case "clear":
		b.Timer = nil
	case "pause", "resume", "add":
		if t == nil {
			return ErrConflict
		}
		switch op {
		case "pause":
			t.RemainingMS = t.remaining(now)
			t.Mode = "paused"
		case "resume":
			if t.Mode == "paused" {
				t.EndsAt = now + t.RemainingMS
			}
			t.Mode = "running"
		case "add":
			t.RemainingMS = min(t.remaining(now)+60000, maxMS)
			t.EndsAt = now + t.RemainingMS
			t.DurationMS = max(t.DurationMS, t.RemainingMS)
		}
	default:
		return ErrInvalid
	}
	b.TimerRev++
	return nil
}

// Valid checks the structural invariants required to apply a saved board.
func (b *Board) Valid() bool {
	if b.NextID < 1 || b.Stage < 0 || b.Stage >= 4 || len(b.Columns) != 3 ||
		b.Cards == nil || b.ActionItems == nil || b.Stamps == nil || b.Groups == nil ||
		len(b.Cards) > maxCards || len(b.Groups) > maxGroups || len(b.Stamps) > maxStamps || len(b.ActionItems) > maxActions || len(b.FollowUps) > 2*maxActions {
		return false
	}
	for _, c := range b.Cards {
		if c.Votes == nil || c.ID == "" || c.AuthorID == "" || !b.hasColumn(c.ColumnID) {
			return false
		}
	}
	return true
}
