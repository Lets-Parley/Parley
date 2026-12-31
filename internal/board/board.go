// Package board implements the whiteboard session kind.
package board

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

const Name = "core.board"

// Limiter spends one batch from the caller's and the room's budgets. A
// non-empty limit names the budget that refused, and wait is when to retry.
type Limiter func(sessionID, userID string) (limit string, wait time.Duration)

// Kind is registered whether or not whiteboards are enabled, so a board made
// while they were on stays readable. Off, it cannot be created or changed.
func Kind(enabled bool, limiter Limiter) session.Kind {
	actions := map[string]session.Action{
		"apply":        {Verb: http.MethodPost, Do: apply(limiter)},
		"freeze":       {Verb: http.MethodPost, FacilitatorOnly: true, Do: setFrozen(true)},
		"unfreeze":     {Verb: http.MethodPost, FacilitatorOnly: true, Do: setFrozen(false)},
		"list-deleted": {Verb: http.MethodPost, FacilitatorOnly: true, Do: listDeleted},
	}
	if !enabled {
		for name, a := range actions {
			a.Do = func(w http.ResponseWriter, _ *http.Request, _ session.ActionCtx) {
				http.Error(w, `{"error":"whiteboards are turned off","code":"disabled"}`, http.StatusForbidden)
			}
			actions[name] = a
		}
	}
	return session.Kind{
		Name:     Name,
		Disabled: !enabled,
		State: func(ctx context.Context, pool *pgxpool.Pool, sess store.Session) (any, error) {
			return state(ctx, pool, sess, enabled)
		},
		NewConfig: func() any { return &struct{}{} },
		CSV:       exportCSV,
		Actions:   actions,
	}
}

// State is the board as the room sees it: live elements only.
type State struct {
	Disabled bool      `json:"disabled,omitempty"`
	Frozen   bool      `json:"frozen"`
	Elements []Element `json:"elements"`
	// Delta marks a state cut down to what changed. Nil means a full snapshot.
	Delta *Delta `json:"delta,omitempty"`

	// rows is every stored row, with only the id and version of a tombstone, and
	// evictedThrough the newest change among those dropped. Neither is ever sent
	// to a client.
	rows           []row
	evictedThrough int64
}

// Delta names the version a cut-down state starts from and the elements deleted
// since then. It may name elements the client never had.
type Delta struct {
	FromVersion int64    `json:"fromVersion"`
	Removed     []string `json:"removed"`
}

var (
	_ session.GuestRedactor = State{}
	_ session.DeltaState    = State{}
)

// Since cuts the board down to the rows changed after version. It reports false
// if a row deleted since then has been evicted, so its removal is unknown.
func (s State) Since(version int64) (any, bool) {
	if version < s.evictedThrough {
		return nil, false
	}
	d := State{Disabled: s.Disabled, Frozen: s.Frozen, Elements: []Element{}, Delta: &Delta{FromVersion: version, Removed: []string{}}}
	for _, r := range s.rows {
		switch {
		case r.ChangedVersion <= version:
		case r.Deleted:
			d.Delta.Removed = append(d.Delta.Removed, r.ID)
		default:
			d.Elements = append(d.Elements, r.Element)
		}
	}
	return d, true
}

// Element is the client-safe half of a row. X and Y are board coordinates even
// inside a section, so ungrouping never moves anything.
type Element struct {
	ID       string            `json:"id"`
	Type     string            `json:"type"`
	AuthorID string            `json:"authorId,omitempty"`
	ParentID string            `json:"parentId,omitempty"`
	SourceID string            `json:"sourceId,omitempty"`
	TargetID string            `json:"targetId,omitempty"`
	X        float64           `json:"x"`
	Y        float64           `json:"y"`
	W        float64           `json:"w"`
	H        float64           `json:"h"`
	Z        string            `json:"z"`
	Text     string            `json:"text"`
	Props    map[string]string `json:"props"`
	GeoRev   int64             `json:"geoRev"`
	TextRev  int64             `json:"textRev"`
	StyleRev int64             `json:"styleRev"`
	Gen      int64             `json:"gen"`
}

// row is an Element with the columns no client is sent.
type row struct {
	Element
	LinkID         string `json:"linkId"`
	ChangedVersion int64  `json:"changedVersion"`
	Deleted        bool   `json:"deleted"`
	DeletedBy      string `json:"deletedBy"`
	DeletedBatch   string `json:"deletedBatch"`
	// Expired is a tombstone past its restore window, purged yet or not.
	Expired bool `json:"expired"`
	// settled is set once the batch being applied has deleted or restored it.
	settled bool
}

// ForGuest hides who made an element unless the guest's roster shows them.
func (s State) ForGuest(seen func(string) bool) any {
	s.Elements = slices.Clone(s.Elements)
	for i, e := range s.Elements {
		if !seen(e.AuthorID) {
			s.Elements[i].AuthorID = ""
		}
	}
	return s
}

type reader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// load reads the version, the board and every row in one statement, so a board is
// never paired with another version's envelope. Unless content is set, a
// tombstone comes back as its id and version alone.
//
// Expiry uses the statement's clock. The transaction's may date from before a
// wait for the session lock, during which the text could have been erased.
func load(ctx context.Context, db reader, sess store.Session, content bool) (frozen bool, evictedThrough int64, rows []row, err error) {
	var version int64
	err = db.QueryRow(ctx, `
		select s.version, b.frozen, b.evicted_through, coalesce((
			select jsonb_agg(case when e.deleted_at is not null and not $4 then
				jsonb_build_object('id', e.id, 'changedVersion', e.changed_version, 'deleted', true)
			else jsonb_build_object(
				'id', e.id, 'type', e.type, 'authorId', e.author_id, 'linkId', e.link_id,
				'parentId', e.parent_id, 'sourceId', e.source_id, 'targetId', e.target_id,
				'x', e.x, 'y', e.y, 'w', e.w, 'h', e.h, 'z', e.z, 'text', e.text, 'props', e.props,
				'geoRev', e.geo_rev, 'textRev', e.text_rev, 'styleRev', e.style_rev, 'gen', e.gen,
				'changedVersion', e.changed_version, 'deleted', e.deleted_at is not null,
				'deletedBy', e.deleted_by, 'deletedBatch', e.deleted_batch,
				'expired', coalesce(e.deleted_at <= statement_timestamp() - $3::interval, false)) end order by e.z, e.id)
			from board_elements e where e.session_id = s.id), '[]')
		from sessions s join boards b on b.session_id = s.id
		where s.id = $1 and s.kind = $2`, sess.ID, Name, store.BoardRestoreWindow, content).Scan(&version, &frozen, &evictedThrough, &rows)
	if err != nil {
		return false, 0, nil, fmt.Errorf("reading whiteboard: %w", err)
	}
	if version != sess.Version {
		return false, 0, nil, session.ErrStateSuperseded
	}
	return frozen, evictedThrough, rows, nil
}

func state(ctx context.Context, pool *pgxpool.Pool, sess store.Session, enabled bool) (any, error) {
	frozen, evictedThrough, rows, err := load(ctx, pool, sess, false)
	if err != nil {
		return nil, err
	}
	s := State{Disabled: !enabled, Frozen: frozen, Elements: []Element{}, rows: rows, evictedThrough: evictedThrough}
	for _, r := range rows {
		if !r.Deleted {
			s.Elements = append(s.Elements, r.Element)
		}
	}
	return s, nil
}
