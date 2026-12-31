package board

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// receipt is what a batch produced. It is stored with the batch, so a retry
// answers the same thing without applying anything twice.
type receipt struct {
	BatchID  string `json:"batch_id"`
	Version  int64  `json:"version"`
	Elements []revs `json:"elements"`
	// Skipped is the arrows that stayed deleted when their element came back.
	Skipped []string `json:"skipped,omitempty"`
}

type revs struct {
	ID       string `json:"id"`
	GeoRev   int64  `json:"geoRev"`
	TextRev  int64  `json:"textRev"`
	StyleRev int64  `json:"styleRev"`
	Gen      int64  `json:"gen"`
}

var errNoAccess = errors.New("no access to this whiteboard")

func apply(limiter Limiter) session.ActionFunc {
	return func(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
		// Charged before the body is read, so a refused batch costs nothing more.
		if limit, wait := limiter(ac.Session.ID, ac.UserID); limit != "" {
			w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
			http.Error(w, `{"error":"too many changes","limit":"`+limit+`"}`, http.StatusTooManyRequests)
			return
		}
		var body struct {
			BatchID        string `json:"batch_id"`
			Ops            []Op   `json:"ops"`
			Guard          *guard `json:"guard"`
			RetryAtVersion *int64 `json:"retryAtVersion"`
		}
		var raw json.RawMessage
		if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &raw); err != nil {
			httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
			return
		}
		// A field this version does not know may be a guard, so it is refused
		// rather than dropped.
		strict := json.NewDecoder(bytes.NewReader(raw))
		strict.DisallowUnknownFields()
		if err := strict.Decode(&body); err != nil {
			writeError(w, r, invalid(-1))
			return
		}
		if len(body.Ops) > maxOps {
			writeError(w, r, refusal{http.StatusRequestEntityTooLarge, "too_large", "too many changes in one batch", -1})
			return
		}
		if !uuidRE.MatchString(body.BatchID) || len(body.Ops) == 0 {
			writeError(w, r, invalid(-1))
			return
		}
		for i, o := range body.Ops {
			if !o.valid() {
				writeError(w, r, invalid(i))
				return
			}
			props, err := canonical(o.Props)
			if err != nil {
				writeError(w, r, invalid(i))
				return
			}
			body.Ops[i].Props = props
		}
		// The retry condition only applies on a receipt miss. Keep the original
		// operations-only hash for clients without a guard.
		var identity any = body.Ops
		if body.Guard != nil {
			identity = struct {
				Ops   []Op
				Guard *guard
			}{body.Ops, body.Guard}
		}
		request, err := json.Marshal(identity)
		if err != nil {
			writeError(w, r, err)
			return
		}
		hash := sha256.Sum256(request)

		var out receipt
		replayed := false
		ctx := r.Context()
		err = (&store.Sessions{Pool: ac.Pool}).WithActiveSession(ctx, ac.Session.ID, ac.UserID, false,
			func(tx pgx.Tx, sess store.Session) error {
				// Before the receipt: someone who has lost the room gets nothing back.
				by, err := authorize(ctx, tx, sess, ac.UserID)
				if err != nil {
					return err
				}
				// A batch id is honored for an hour at most. After that it is a new batch.
				if _, err := tx.Exec(ctx, "delete from board_batches where session_id = $1 and created_at < now() - $2::interval",
					sess.ID, receiptWindow); err != nil {
					return fmt.Errorf("pruning whiteboard batches: %w", err)
				}
				var stored []byte
				err = tx.QueryRow(ctx, `
					select request_hash, result from board_batches
					where session_id = $1 and actor_id = $2 and batch_id = $3`,
					sess.ID, by.id, body.BatchID).Scan(&stored, &out)
				if err == nil {
					if !bytes.Equal(stored, hash[:]) {
						return conflict("batch_reused", "that batch id was used for different changes", -1)
					}
					replayed = true
					return nil
				}
				if !errors.Is(err, pgx.ErrNoRows) {
					return fmt.Errorf("reading a whiteboard batch: %w", err)
				}
				if body.RetryAtVersion != nil && *body.RetryAtVersion != sess.Version {
					return conflict("stale", "the board changed before the retry could be confirmed", -1)
				}
				frozen, evicted, rows, err := load(ctx, tx, sess, true)
				if err != nil {
					return err
				}
				if frozen && !by.facilitator {
					return conflict("frozen", "the whiteboard is frozen", -1)
				}
				d := newDraft(body.BatchID, rows, body.Ops)
				for i, o := range body.Ops {
					if err := d.apply(i, o, by); err != nil {
						return err
					}
				}
				if body.Guard != nil {
					if err := body.Guard.check(d, rows, sess.Version, evicted); err != nil {
						return err
					}
				}
				out = receipt{BatchID: body.BatchID, Version: sess.Version + 1}
				return save(ctx, tx, sess, by, d, hash[:], &out)
			})
		if err != nil {
			writeError(w, r, err)
			return
		}
		if !replayed {
			ac.Broadcast(ctx, ac.Session.ID)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
	}
}

// authorize reads the actor's membership or live link in the writing
// transaction, and locks it until the write commits.
func authorize(ctx context.Context, tx pgx.Tx, sess store.Session, userID string) (actor, error) {
	by := actor{id: userID, facilitator: sess.FacilitatorID == userID}
	var allowed bool
	err := tx.QueryRow(ctx, `
		select coalesce((select link_id::text from users where id = $3), ''),
		    exists (select 1 from members where space_id = $1 and user_id = $3 for share)
		    or exists (
		        select 1 from users u join session_links l on l.id = u.link_id
		        where u.id = $3 and l.session_id = $2 and l.revoked_at is null
		            and l.expires_at > clock_timestamp() for share of l)`,
		sess.SpaceID, sess.ID, userID).Scan(&by.linkID, &allowed)
	if err != nil {
		return by, fmt.Errorf("checking whiteboard access: %w", err)
	}
	if !allowed {
		return by, errNoAccess
	}
	return by, nil
}

func save(ctx context.Context, tx pgx.Tx, sess store.Session, by actor, d *draft, hash []byte, out *receipt) error {
	var batch pgx.Batch
	for _, e := range d.touched {
		out.Elements = append(out.Elements, revs{e.ID, e.GeoRev, e.TextRev, e.StyleRev, e.Gen})
		batch.Queue(`
			insert into board_elements (session_id, id, type, author_id, link_id, parent_id, source_id, target_id,
				x, y, w, h, z, text, props,
				geo_rev, text_rev, style_rev, gen, changed_version, deleted_at, deleted_by, deleted_batch)
			values ($1, $2, $3, nullif($4, '')::uuid, nullif($5, '')::uuid, nullif($6, '')::uuid, nullif($7, '')::uuid,
				nullif($8, '')::uuid, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
				case when $21 then now() end, nullif($22, '')::uuid, nullif($23, '')::uuid)
			on conflict (session_id, id) do update set
				parent_id = excluded.parent_id, source_id = excluded.source_id, target_id = excluded.target_id,
				x = excluded.x, y = excluded.y, w = excluded.w, h = excluded.h, z = excluded.z,
				text = excluded.text, props = excluded.props, geo_rev = excluded.geo_rev,
				text_rev = excluded.text_rev, style_rev = excluded.style_rev, gen = excluded.gen,
				changed_version = excluded.changed_version, deleted_at = excluded.deleted_at,
				deleted_by = excluded.deleted_by, deleted_batch = excluded.deleted_batch`,
			sess.ID, e.ID, e.Type, e.AuthorID, e.LinkID, e.ParentID, e.SourceID, e.TargetID,
			e.X, e.Y, e.W, e.H, e.Z, e.Text, e.Props,
			e.GeoRev, e.TextRev, e.StyleRev, e.Gen, out.Version, e.Deleted, e.DeletedBy, e.DeletedBatch)
	}
	for _, a := range d.skipped {
		// A later op in the batch may have brought it back after all.
		if a.Deleted && !slices.Contains(out.Skipped, a.ID) {
			out.Skipped = append(out.Skipped, a.ID)
		}
	}
	batch.Queue(`update board_elements set text = '', props = '{}'
		where session_id = $1 and deleted_at <= now() - $2::interval and (text <> '' or props <> '{}')`, sess.ID, store.BoardRestoreWindow)
	// n counts back from each person's newest tombstone, so the highest n is the
	// oldest one of whoever holds the most. Nobody can push out another's by
	// creating and deleting.
	batch.Queue(`
		with evicted as (
			delete from board_elements where session_id = $1 and id in (
				select id from (
					select id, changed_version,
						row_number() over (partition by deleted_by order by changed_version desc, id desc) n
					from board_elements where session_id = $1 and deleted_at is not null) t
				order by n desc, changed_version, id
				limit greatest((select count(*) from board_elements where session_id = $1) - $2, 0))
			returning changed_version)
		update boards set evicted_through = greatest(evicted_through, (select max(changed_version) from evicted))
		where session_id = $1 and exists (select 1 from evicted)`, sess.ID, maxRows)
	batch.Queue(`insert into board_batches (session_id, actor_id, batch_id, request_hash, result)
		values ($1, $2, $3, $4, $5)`, sess.ID, by.id, out.BatchID, hash, out)
	batch.Queue(`delete from board_batches where ctid = any (array(
		select ctid from board_batches where session_id = $1 order by created_at desc offset $2))`, sess.ID, maxReceipts)
	batch.Queue("update sessions set version = $2 where id = $1", sess.ID, out.Version)
	if err := tx.SendBatch(ctx, &batch).Close(); err != nil {
		return fmt.Errorf("saving whiteboard: %w", err)
	}
	return nil
}

func setFrozen(frozen bool) session.ActionFunc {
	return func(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
		ctx := r.Context()
		changed := false
		err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(ctx, ac.Session.ID, ac.UserID, true,
			func(tx pgx.Tx, sess store.Session) error {
				if _, err := authorize(ctx, tx, sess, ac.UserID); err != nil {
					return err
				}
				tag, err := tx.Exec(ctx, "update boards set frozen = $2 where session_id = $1 and frozen <> $2", sess.ID, frozen)
				if err != nil || tag.RowsAffected() == 0 {
					return err
				}
				changed = true
				_, err = tx.Exec(ctx, "update sessions set version = version + 1 where id = $1", sess.ID)
				return err
			})
		if err != nil {
			writeError(w, r, err)
			return
		}
		if changed {
			ac.Broadcast(ctx, ac.Session.ID)
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// listDeleted answers with what the facilitator can still restore, latest first.
func listDeleted(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	var rows []row
	ctx := r.Context()
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(ctx, ac.Session.ID, ac.UserID, true,
		func(tx pgx.Tx, sess store.Session) error {
			if _, err := authorize(ctx, tx, sess, ac.UserID); err != nil {
				return err
			}
			var err error
			_, _, rows, err = load(ctx, tx, sess, true)
			return err
		})
	if err != nil {
		writeError(w, r, err)
		return
	}
	slices.SortStableFunc(rows, func(a, b row) int { return cmp.Compare(b.ChangedVersion, a.ChangedVersion) })
	elements := []Element{}
	for _, e := range rows {
		if e.Deleted && !e.Expired {
			elements = append(elements, e.Element)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"elements": elements})
}

func writeError(w http.ResponseWriter, r *http.Request, err error) {
	var no refusal
	switch {
	case errors.As(err, &no):
		body := map[string]any{"error": no.msg, "code": no.code}
		if no.op >= 0 {
			body["op"] = no.op
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(no.status)
		_ = json.NewEncoder(w).Encode(body)
	case errors.Is(err, errNoAccess), errors.Is(err, store.ErrNotFacilitator):
		http.Error(w, `{"error":"this action is not allowed"}`, http.StatusForbidden)
	case errors.Is(err, store.ErrSessionEnded):
		http.Error(w, `{"error":"this session has ended"}`, http.StatusConflict)
	case errors.Is(err, store.ErrNoSession):
		http.Error(w, `{"error":"no such session"}`, http.StatusNotFound)
	default:
		httprequest.WriteServerError(r.Context(), w, err, "could not update the whiteboard")
	}
}
