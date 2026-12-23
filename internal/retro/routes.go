package retro

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/retro/board"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

func action(name string) session.ActionFunc {
	return func(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
		var body json.RawMessage
		err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body)
		if errors.Is(err, io.EOF) {
			body = json.RawMessage("{}")
		} else if err != nil {
			httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
			return
		}
		if body[0] != '{' {
			http.Error(w, `{"error":"expected a JSON object"}`, http.StatusBadRequest)
			return
		}
		ctx := r.Context()
		sessions := &store.Sessions{Pool: ac.Pool}
		var changed, refresh bool
		err = sessions.WithActiveSession(ctx, ac.Session.ID, ac.UserID, board.FacilitatorOnly(name),
			func(tx pgx.Tx, sess store.Session) error {
				history := name == "set-follow-up"
				if err := authorize(ctx, tx, sess, ac.UserID, history || board.FacilitatorOnly(name)); err != nil {
					return err
				}
				b, offered, err := load(ctx, tx, sess, history)
				if err != nil {
					return err
				}
				before := b.Open(sess.ID)
				if err := b.Apply(name, ac.UserID, body, time.Now(), offered); err != nil {
					return err
				}
				refresh = !slices.Equal(before, b.Open(sess.ID))
				changed, err = save(ctx, tx, sess, b)
				return err
			})
		if err != nil {
			writeError(w, err)
			return
		}
		if changed {
			ac.Broadcast(ctx, ac.Session.ID)
			if refresh {
				refreshSuccessor(ctx, ac, sessions)
			}
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func authorize(ctx context.Context, tx pgx.Tx, sess store.Session, userID string, memberOnly bool) error {
	var allowed bool
	err := tx.QueryRow(ctx, `
		select exists (select 1 from members where space_id = $1 and user_id = $3 for share)
		    or (not $4 and exists (
		        select 1 from users u join session_links l on l.id = u.link_id
		        where u.id = $3 and l.session_id = $2 and l.revoked_at is null
		            and l.expires_at > clock_timestamp() for share of l))`,
		sess.SpaceID, sess.ID, userID, memberOnly).Scan(&allowed)
	if err != nil {
		return fmt.Errorf("checking retrospective access: %w", err)
	}
	if !allowed {
		return board.ErrForbidden
	}
	return nil
}

func save(ctx context.Context, tx pgx.Tx, sess store.Session, b *board.Board) (bool, error) {
	tag, err := tx.Exec(ctx, `
		update retro_boards set document = $2, updated_at = clock_timestamp()
		where session_id = $1 and document is distinct from $2`, sess.ID, b)
	if err != nil {
		return false, fmt.Errorf("saving retrospective: %w", err)
	}
	if tag.RowsAffected() == 0 && sess.Revealed == b.Revealed {
		return false, nil
	}
	_, err = tx.Exec(ctx, "update sessions set version = version + 1, revealed = $2 where id = $1", sess.ID, b.Revealed)
	if err != nil {
		return false, fmt.Errorf("updating retrospective version: %w", err)
	}
	return true, nil
}

// The predecessor has committed. Refresh only the room whose live offers
// changed, without holding both session locks at once.
func refreshSuccessor(ctx context.Context, ac session.ActionCtx, sessions *store.Sessions) {
	// The request may have gone away during the first broadcast.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
	defer cancel()
	var id string
	err := ac.Pool.QueryRow(ctx, `
		select s.id from retro_predecessors link join sessions s on s.id = link.session_id
		where link.previous_session_id = $1 and s.space_id = $2 and s.kind = $3 and s.ended_at is null`,
		ac.Session.ID, ac.Session.SpaceID, Name).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return
	}
	if err != nil {
		slog.Error("finding next retrospective", "session", ac.Session.ID, "error", err)
		return
	}
	bumped, err := sessions.BumpLiveVersion(ctx, id)
	if err != nil {
		slog.Error("refreshing next retrospective", "session", id, "error", err)
		return
	}
	if bumped {
		ac.Broadcast(ctx, id)
	}
}

func writeError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFacilitator), errors.Is(err, board.ErrForbidden):
		http.Error(w, `{"error":"this action is not allowed"}`, http.StatusForbidden)
	case errors.Is(err, store.ErrSessionEnded):
		http.Error(w, `{"error":"this session has ended"}`, http.StatusConflict)
	case errors.Is(err, board.ErrRevealed):
		http.Error(w, `{"error":"authors are visible now","code":"authors_revealed"}`, http.StatusConflict)
	case errors.Is(err, board.ErrConflict):
		http.Error(w, `{"error":"the board cannot accept that change"}`, http.StatusConflict)
	case errors.Is(err, board.ErrNotFound), errors.Is(err, store.ErrNoSession):
		http.Error(w, `{"error":"no such retrospective item"}`, http.StatusNotFound)
	case errors.Is(err, board.ErrInvalid):
		http.Error(w, `{"error":"invalid retrospective action"}`, http.StatusBadRequest)
	default:
		http.Error(w, `{"error":"could not update the retrospective"}`, http.StatusInternalServerError)
	}
}
