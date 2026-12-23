package standup

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// maxCommitmentChars mirrors the column's char_length check. Characters, not
// bytes, for the same reason putEntry counts characters: a byte count rejects
// legal text in any non-ASCII script.
const maxCommitmentChars = 500

// errNoCommitment is "nothing of yours matched": an id belonging to somebody
// else, an id that never existed, or one already finished. All three are the
// same 404 on purpose — telling the caller which would be an existence oracle
// for other people's commitments.
var errNoCommitment = errors.New("no open commitment of yours with that id")

// commitmentBody is the shape every commitment action decodes. There is
// deliberately no userId in it: each action scopes on ac.UserID, which is what
// keeps one person's click off another person's row.
type commitmentBody struct {
	ID          string    `json:"id"`
	Text        string    `json:"text"`
	Done        bool      `json:"done"`
	UndoReceipt bool      `json:"undoReceipt"`
	ClosedAt    time.Time `json:"closedAt"`
}

func decodeCommitment(w http.ResponseWriter, r *http.Request) (commitmentBody, bool) {
	var body commitmentBody
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return body, false
	}
	return body, true
}

func writeCommitmentError(ctx context.Context, w http.ResponseWriter, err error, fallback string) {
	if errors.Is(err, errNoCommitment) {
		http.Error(w, `{"error":"that commitment is not yours, or is already finished"}`, http.StatusNotFound)
		return
	}
	writeMutationError(ctx, w, err, fallback)
}

// addCommitment opens a commitment for the caller in this session's space.
//
// The text is validated here rather than left to the column's check
// constraint: a raw constraint violation comes back through
// writeMutationError's default branch as a 500, which tells the person nothing
// about the sentence they just typed.
func addCommitment(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	body, ok := decodeCommitment(w, r)
	if !ok {
		return
	}
	text := strings.TrimSpace(body.Text)
	if text == "" || utf8.RuneCountInString(text) > maxCommitmentChars {
		http.Error(w, `{"error":"a commitment needs some text, and at most 500 characters"}`, http.StatusBadRequest)
		return
	}
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, false,
		func(tx pgx.Tx, sess store.Session) error {
			if _, err := tx.Exec(r.Context(), `
				insert into standup_commitments (space_id, user_id, text, opened_session_id)
				values ($1, $2, $3, $4)`,
				sess.SpaceID, ac.UserID, text, sess.ID); err != nil {
				return err
			}
			return bumpVersion(r, tx, sess)
		})
	if err != nil {
		writeCommitmentError(r.Context(), w, err, "could not add your commitment")
		return
	}
	done(w, r, ac)
}

// answerCommitment records "done" or "not yet" against one open commitment of
// the caller's. Yes closes it and it leaves the open list; no carries it into
// the next standup and it stays.
//
// The carry count moves at most once per session. carried is read as "this
// survived N standups", so a mis-click and its correction in one sitting — No,
// Change, No — must be one carry, not two; without that, a commitment opened
// minutes ago renders as stuck. carried_session_id is what makes the repeat a
// no-op, and it is deliberately left alone by a yes: closing is not a carry.
//
// Both statements assert rows-affected. Without that, answering somebody
// else's id — or one already closed — would match nothing and still return
// 204, telling the client the list moved when it did not.
func answerCommitment(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	body, ok := decodeCommitment(w, r)
	if !ok {
		return
	}
	if body.ID == "" {
		http.Error(w, `{"error":"which commitment?"}`, http.StatusBadRequest)
		return
	}
	var closedAt *time.Time
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, false,
		func(tx pgx.Tx, sess store.Session) error {
			err := tx.QueryRow(r.Context(), `
				update standup_commitments
				set closed_at = case when $4 then clock_timestamp() else closed_at end,
				    closed_session_id = case when $4 then $5::uuid else closed_session_id end,
				    closed_reason = case when $4 then 'landed' else closed_reason end,
				    carried = carried + case when $4 then 0
				                             when carried_session_id is distinct from $5::uuid then 1
				                             else 0 end,
				    carried_session_id = case when $4 then carried_session_id else $5::uuid end
				where id = $1 and user_id = $2 and space_id = $3 and closed_at is null
				returning closed_at`,
				body.ID, ac.UserID, sess.SpaceID, body.Done, sess.ID).Scan(&closedAt)
			if err := commitmentLookupError(err); err != nil {
				return err
			}
			return bumpVersion(r, tx, sess)
		})
	if err != nil {
		writeCommitmentError(r.Context(), w, err, "could not record your answer")
		return
	}
	doneCommitment(w, r, ac, body.UndoReceipt, closedAt)
}

// dropCommitment closes one of the caller's open commitments without it having
// landed: the work was abandoned, not finished. It closes exactly as a yes
// does, so the commitment leaves the open list and is never asked about
// again, and it leaves the carry count alone, so the stuck rule is untouched.
// Only closed_reason tells the two apart.
func dropCommitment(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	body, ok := decodeCommitment(w, r)
	if !ok {
		return
	}
	if body.ID == "" {
		http.Error(w, `{"error":"which commitment?"}`, http.StatusBadRequest)
		return
	}
	var closedAt *time.Time
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, false,
		func(tx pgx.Tx, sess store.Session) error {
			err := tx.QueryRow(r.Context(), `
				update standup_commitments
				set closed_at = clock_timestamp(), closed_session_id = $4, closed_reason = 'dropped'
				where id = $1 and user_id = $2 and space_id = $3 and closed_at is null
				returning closed_at`,
				body.ID, ac.UserID, sess.SpaceID, sess.ID).Scan(&closedAt)
			if err := commitmentLookupError(err); err != nil {
				return err
			}
			return bumpVersion(r, tx, sess)
		})
	if err != nil {
		writeCommitmentError(r.Context(), w, err, "could not drop your commitment")
		return
	}
	doneCommitment(w, r, ac, body.UndoReceipt, closedAt)
}

func doneCommitment(w http.ResponseWriter, r *http.Request, ac session.ActionCtx, wantsReceipt bool, closedAt *time.Time) {
	if !wantsReceipt || closedAt == nil {
		done(w, r, ac)
		return
	}
	ac.Broadcast(r.Context(), ac.Session.ID)
	w.Header().Set("Content-Type", "application/json")
	// The write is committed and only the client disconnect can fail this response.
	_ = json.NewEncoder(w).Encode(struct {
		ClosedAt time.Time `json:"closedAt"`
	}{closedAt.UTC()})
}

func undoCommitment(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	body, ok := decodeCommitment(w, r)
	if !ok {
		return
	}
	if body.ID == "" || body.ClosedAt.IsZero() {
		http.Error(w, `{"error":"which commitment and closure?"}`, http.StatusBadRequest)
		return
	}
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, false,
		func(tx pgx.Tx, sess store.Session) error {
			// Match the exact closure so a delayed request cannot reopen a subsequent one.
			tag, err := tx.Exec(r.Context(), `
				update standup_commitments
				set closed_at = null, closed_session_id = null, closed_reason = null
				where id = $1 and user_id = $2 and space_id = $3 and closed_session_id = $4
				  and closed_at = $5 and closed_at > clock_timestamp() - interval '5 seconds'`,
				body.ID, ac.UserID, sess.SpaceID, sess.ID, body.ClosedAt)
			if err := notMine(tag, err); err != nil {
				return err
			}
			return bumpVersion(r, tx, sess)
		})
	if errors.Is(err, errNoCommitment) {
		http.Error(w, `{"error":"that commitment's undo is no longer available"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		writeMutationError(r.Context(), w, err, "could not undo your answer")
		return
	}
	done(w, r, ac)
}

// removeCommitment withdraws one of the caller's open commitments. A finished
// one is left alone: it is already off the list, and deleting it would be an
// undo of somebody's answer rather than a withdrawal.
func removeCommitment(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	body, ok := decodeCommitment(w, r)
	if !ok {
		return
	}
	if body.ID == "" {
		http.Error(w, `{"error":"which commitment?"}`, http.StatusBadRequest)
		return
	}
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, false,
		func(tx pgx.Tx, sess store.Session) error {
			tag, err := tx.Exec(r.Context(), `
				delete from standup_commitments
				where id = $1 and user_id = $2 and space_id = $3 and closed_at is null`,
				body.ID, ac.UserID, sess.SpaceID)
			if err := notMine(tag, err); err != nil {
				return err
			}
			return bumpVersion(r, tx, sess)
		})
	if err != nil {
		writeCommitmentError(r.Context(), w, err, "could not remove your commitment")
		return
	}
	done(w, r, ac)
}

// notMine maps a write that matched nothing onto errNoCommitment, including
// the malformed-id case: an id that is not a uuid at all is simply not a
// commitment of the caller's, the way store.Links.Revoke reads 22P02.
func notMine(tag pgconn.CommandTag, err error) error {
	if err := commitmentLookupError(err); err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errNoCommitment
	}
	return nil
}

func commitmentLookupError(err error) error {
	var pgErr *pgconn.PgError
	if errors.Is(err, pgx.ErrNoRows) || (errors.As(err, &pgErr) && pgErr.Code == "22P02") {
		return errNoCommitment
	}
	return err
}

func bumpVersion(r *http.Request, tx pgx.Tx, sess store.Session) error {
	_, err := tx.Exec(r.Context(), "update sessions set version = version + 1 where id = $1", sess.ID)
	return err
}
