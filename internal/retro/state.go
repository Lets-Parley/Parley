// Package retro implements the native retrospective session kind.
package retro

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/retro/board"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

const Name = "core.retro"

func Kind() session.Kind {
	actions := make(map[string]session.Action)
	for _, name := range board.Actions() {
		actions[name] = session.Action{
			Verb:            http.MethodPost,
			FacilitatorOnly: board.FacilitatorOnly(name),
			Do:              action(name),
		}
	}
	return session.Kind{
		Name:      Name,
		State:     state,
		NewConfig: func() any { return &struct{}{} },
		CSV:       func(_ context.Context, env session.Envelope) ([][]string, error) { return exportCSV(env) },
		Actions:   actions,
	}
}

var _ session.GuestRedactor = board.State{}

type reader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// Read both boards at one snapshot. A concurrent conceal must never pair
// a newer board with an earlier envelope's reveal flag.
func load(ctx context.Context, db reader, sess store.Session, history bool) (*board.Board, []board.FollowUp, error) {
	var current board.Board
	var previous *board.Board
	var previousID string
	var version int64
	var revealed bool
	err := db.QueryRow(ctx, `
		select s.version, s.revealed, b.document, coalesce(p.id::text, ''), pb.document
		from sessions s join retro_boards b on b.session_id = s.id and b.schema_version = 1
		left join retro_predecessors link on link.session_id = s.id and s.ended_at is null and $2
		left join sessions p on p.id = link.previous_session_id and p.space_id = s.space_id and p.kind = s.kind
		left join retro_boards pb on pb.session_id = p.id and pb.schema_version = 1
		where s.id = $1 and s.kind = $3`, sess.ID, history, Name).
		Scan(&version, &revealed, &current, &previousID, &previous)
	if err != nil {
		return nil, nil, fmt.Errorf("reading retrospective: %w", err)
	}
	if version != sess.Version || revealed != sess.Revealed {
		return nil, nil, session.ErrStateSuperseded
	}
	if !current.Valid() || previousID != "" && (previous == nil || !previous.Valid()) {
		return nil, nil, fmt.Errorf("invalid retrospective document")
	}
	current.Revealed = revealed
	var offered []board.FollowUp
	if previous != nil {
		offered = previous.Open(previousID)
	}
	return &current, offered, nil
}

func state(ctx context.Context, pool *pgxpool.Pool, sess store.Session) (any, error) {
	b, offered, err := load(ctx, pool, sess, true)
	if err != nil {
		return nil, err
	}
	names := make(map[string]string)
	if sess.Revealed {
		rows, err := pool.Query(ctx, "select id, name from users where id = any($1::uuid[])", b.AuthorIDs())
		if err != nil {
			return nil, fmt.Errorf("reading retrospective authors: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var id, name string
			if err := rows.Scan(&id, &name); err != nil {
				return nil, fmt.Errorf("reading retrospective author: %w", err)
			}
			names[id] = name
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("reading retrospective authors: %w", err)
		}
	}
	st := b.Project(time.Now(), true, names, offered)
	st.CreatedAt = sess.CreatedAt
	return st, nil
}
