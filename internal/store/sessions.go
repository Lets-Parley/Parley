package store

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/retro/board"
)

var (
	ErrNoSession      = errors.New("no such session")
	ErrNotEligible    = errors.New("not eligible")
	ErrNotFacilitator = errors.New("not facilitator")
	ErrSessionEnded   = errors.New("session ended")
	ErrKindRetired    = errors.New("session kind retired")
	// ErrKindElsewhere is returned when a space's org is not the org the kind
	// belongs to. A kind a plugin provides belongs to the org that installed
	// it; a core kind belongs to no org and so is never this.
	ErrKindElsewhere = errors.New("session kind belongs to another org")
)

// FacilitatorGrace is how long a facilitator must be unseen before any member
// may claim the role.
const FacilitatorGrace = 60 * time.Second

type Session struct {
	ID                string     `json:"id"`
	SpaceID           string     `json:"spaceId"`
	Kind              string     `json:"kind"`
	Title             string     `json:"title"`
	Config            []byte     `json:"-"`
	Phase             string     `json:"phase"`
	Revealed          bool       `json:"revealed"`
	Version           int64      `json:"version"`
	FacilitatorID     string     `json:"facilitatorId"`
	FacilitatorSeenAt time.Time  `json:"-"`
	CreatedAt         time.Time  `json:"createdAt"`
	EndedAt           *time.Time `json:"endedAt"`
	// ThrowsEnabled is the facilitator's room switch for throws.
	ThrowsEnabled bool `json:"throwsEnabled"`
}

type Sessions struct {
	Pool          *pgxpool.Pool
	ObserveCommit func(time.Duration, error)
}

const sessionCols = "id, space_id, kind, title, config, phase, revealed, version, facilitator_id, facilitator_seen_at, created_at, ended_at, throws_enabled"

func scanSession(row pgx.Row) (Session, error) {
	var s Session
	err := row.Scan(&s.ID, &s.SpaceID, &s.Kind, &s.Title, &s.Config, &s.Phase,
		&s.Revealed, &s.Version, &s.FacilitatorID, &s.FacilitatorSeenAt, &s.CreatedAt, &s.EndedAt, &s.ThrowsEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrNoSession
	}
	return s, err
}

func (s *Sessions) Create(ctx context.Context, spaceID, kind, title string, config []byte, facilitatorID string, limit int) (Session, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Session{}, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "select id from spaces where id = $1 for update", spaceID); err != nil {
		return Session{}, err
	}
	var count int
	if err := tx.QueryRow(ctx, "select count(*) from sessions where space_id = $1", spaceID).Scan(&count); err != nil {
		return Session{}, err
	}
	if count >= limit {
		return Session{}, ErrQuotaExceeded
	}
	// Share-lock the kind row, when one exists, before the insert. Uninstall
	// retires a kind with an UPDATE, and FOR SHARE conflicts with that UPDATE,
	// so the two transactions exclude each other. This one waits out an
	// in-flight retirement and the insert below then sees the committed
	// retired_at; the uninstall waits out this transaction and its re-check
	// sees the session. FOR SHARE, not FOR UPDATE, so two creates of the same
	// live kind do not block each other. A missing row is left to the foreign
	// key, which names it: locking inside the insert's NOT EXISTS would lock a
	// retired or wrong-org row instead of the active one.
	var pluginOwned bool
	if err := tx.QueryRow(ctx,
		"select org_id is not null from session_kinds where kind = $1 for share", kind).Scan(&pluginOwned); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return Session{}, fmt.Errorf("locking session kind %q: %w", kind, err)
	}
	// The retired-kind guard rides along with the insert so the two see one
	// snapshot: a kind retired between a separate check and this statement
	// would otherwise still get a session. A kind with no session_kinds row at
	// all satisfies the guard and is left to the foreign key, which names the
	// missing row far better than a retired-kind refusal would.
	// The org half rides along with it for the same reason: a kind that
	// belongs to another org's install must not be creatable here, and reading
	// the ownership separately would let an install land between the read and
	// the insert.
	sess, err := scanSession(tx.QueryRow(ctx,
		"insert into sessions (space_id, kind, title, config, facilitator_id) "+
			"select $1, $2, $3, $4, $5 "+
			"where not exists (select 1 from session_kinds k where k.kind = $2 and ("+
			"  k.retired_at is not null"+
			"  or (k.org_id is not null and k.org_id <> (select org_id from spaces where id = $1))"+
			")) "+
			"returning "+sessionCols,
		spaceID, kind, title, config, facilitatorID))
	if errors.Is(err, ErrNoSession) {
		// Both refusals look identical from here — one statement, no row — so
		// the reason is read back for the message only. The refusal already
		// happened; this cannot turn it into an acceptance.
		return Session{}, refusedKind(ctx, tx, spaceID, kind)
	}
	if err != nil {
		return Session{}, err
	}
	if kind == "core.retro" {
		if _, err := tx.Exec(ctx, "insert into retro_boards(session_id,document) values ($1,$2)", sess.ID, board.New()); err != nil {
			return Session{}, fmt.Errorf("initializing retrospective: %w", err)
		}
		if _, err := tx.Exec(ctx, `
            insert into retro_predecessors(previous_session_id, session_id)
            select id, $1 from sessions
            where space_id = $2 and kind = $3 and ended_at is not null
            order by ended_at desc, id desc limit 1
            on conflict (previous_session_id) do nothing`, sess.ID, spaceID, kind); err != nil {
			return Session{}, fmt.Errorf("claiming previous retrospective: %w", err)
		}
	}
	if kind == "core.board" {
		if _, err := tx.Exec(ctx, "insert into boards(session_id) values ($1)", sess.ID); err != nil {
			return Session{}, fmt.Errorf("initializing whiteboard: %w", err)
		}
	}
	if pluginOwned {
		// The space row is still locked, so two creates cannot pick different
		// winners for the same predecessor. The unique claim also survives a
		// retry after commit. No predecessor or grant means no row to write.
		if _, err := tx.Exec(ctx, `
			insert into plugin_session_predecessors (install_id, previous_session_id, session_id)
			select i.id, previous.id, $1
			from session_kinds k
			join spaces sp on sp.id = $2 and sp.org_id = k.org_id
			join plugin_installs i on i.name = k.provider and i.org_id = sp.org_id and i.enabled
			join plugin_grants g on g.install_id = i.id and g.capability = 'session:history' and g.scope = ''
			cross join lateral (
				select id from sessions
				where space_id = sp.id and kind = k.kind and ended_at is not null
				order by ended_at desc, id desc
				limit 1
			) previous
			where k.kind = $3
			on conflict (install_id, previous_session_id) do nothing`, sess.ID, sess.SpaceID, sess.Kind); err != nil {
			return Session{}, fmt.Errorf("recording the plugin session predecessor: %w", err)
		}
	}
	return sess, tx.Commit(ctx)
}

// refusedKind says which guard the insert's predicate refused on. It runs in
// the same transaction, after the refusal, so what it reads is the snapshot
// the refusal was made against.
func refusedKind(ctx context.Context, tx pgx.Tx, spaceID, kind string) error {
	var retired bool
	err := tx.QueryRow(ctx,
		"select k.retired_at is not null from session_kinds k where k.kind = $1", kind).Scan(&retired)
	if errors.Is(err, pgx.ErrNoRows) {
		// No row at all cannot reach here — the predicate lets it through to
		// the foreign key — but a kind deleted underneath us would, and
		// "retired" is the truthful answer for a kind that is gone.
		return ErrKindRetired
	}
	if err != nil {
		return fmt.Errorf("reading why session kind %q was refused: %w", kind, err)
	}
	if retired {
		return ErrKindRetired
	}
	return ErrKindElsewhere
}

// OfferableKinds lists the kinds this org may create: the instance-wide ones
// plus the ones its own installs provide, minus anything retired, in name
// order. Retiring a kind keeps its row — existing sessions still resolve
// through the foreign key — so this is what stops it being offered again.
func (s *Sessions) OfferableKinds(ctx context.Context, orgID string) ([]string, error) {
	opts, err := s.OfferableKindOptions(ctx, orgID)
	if err != nil {
		return nil, err
	}
	out := make([]string, len(opts))
	for i, o := range opts {
		out[i] = o.Kind
	}
	return out, nil
}

// KindOption is one offerable kind as the create dialog shows it. Plugin is
// true for a kind an install provides, which the browser has no room of its
// own for.
type KindOption struct {
	IconPNG string `json:"icon_png,omitempty"`
	Kind    string `json:"kind"`
	Display string `json:"display"`
	Plugin  bool   `json:"plugin"`
}

// OfferableKindOptions is OfferableKinds with labels and icons from trusted signers.
func (s *Sessions) OfferableKindOptions(ctx context.Context, orgID string, trustedKeyIDs ...string) ([]KindOption, error) {
	// A kind whose install is switched off stops being offered at once: the
	// row survives a disable, because a disable is reversible, so it is the
	// install's own enabled flag that decides.
	rows, err := s.Pool.Query(ctx, `
		select k.kind, k.display, k.org_id is not null,
		       case when p.bundle_key_id = any($2::text[]) then k.icon_png else '' end
		from session_kinds k
		left join plugin_installs p on p.name = k.provider and p.org_id = k.org_id
		where k.retired_at is null
		  and (k.org_id is null or (k.org_id = $1 and p.enabled))
		order by k.kind`, orgID, trustedKeyIDs)
	if err != nil {
		return nil, fmt.Errorf("listing offerable session kinds: %w", err)
	}
	defer rows.Close()
	out := []KindOption{}
	for rows.Next() {
		var o KindOption
		if err := rows.Scan(&o.Kind, &o.Display, &o.Plugin, &o.IconPNG); err != nil {
			return nil, fmt.Errorf("scanning an offerable session kind: %w", err)
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// KindDisplays maps each of kinds to its display name for a session list in
// orgID. It does not filter on retired or enabled — a room outlives the kind
// that opened it — but it does filter on the org: a kind belonging to another
// org resolves to nothing, so its name never leaks. A kind with no row in
// reach is absent, and the caller falls back to the id.
func (s *Sessions) KindDisplays(ctx context.Context, orgID string, kinds []string) (map[string]string, error) {
	rows, err := s.Pool.Query(ctx,
		"select kind, display from session_kinds where kind = any($1) and (org_id is null or org_id = $2)",
		kinds, orgID)
	if err != nil {
		return nil, fmt.Errorf("reading session kind display names: %w", err)
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var k, d string
		if err := rows.Scan(&k, &d); err != nil {
			return nil, fmt.Errorf("scanning a session kind display name: %w", err)
		}
		out[k] = d
	}
	return out, rows.Err()
}

func (s *Sessions) ByID(ctx context.Context, id string) (Session, error) {
	return scanSession(s.Pool.QueryRow(ctx, "select "+sessionCols+" from sessions where id = $1", id))
}

func (s *Sessions) ListBySpace(ctx context.Context, spaceID string) ([]Session, error) {
	rows, err := s.Pool.Query(ctx,
		"select "+sessionCols+" from sessions where space_id = $1 order by created_at desc limit 50", spaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Session{}
	for rows.Next() {
		sess, err := scanSession(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sess)
	}
	return out, rows.Err()
}

func (s *Sessions) withLockedSession(ctx context.Context, id, actorID string, facilitatorOnly, activeOnly bool, fn func(pgx.Tx, Session) error) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	sess, err := scanSession(tx.QueryRow(ctx,
		"select "+sessionCols+" from sessions where id = $1 for update", id))
	if err != nil {
		return err
	}
	if facilitatorOnly && sess.FacilitatorID != actorID {
		return ErrNotFacilitator
	}
	if activeOnly && sess.EndedAt != nil {
		return ErrSessionEnded
	}
	if err := fn(tx, sess); err != nil {
		return err
	}
	if s.ObserveCommit == nil {
		return tx.Commit(ctx)
	}
	start := time.Now()
	err = tx.Commit(ctx)
	s.ObserveCommit(time.Since(start), err)
	return err
}

// WithActiveSession locks the session row, revalidates current facilitator
// authority when required, and commits fn in the same transaction. Authority
// is checked before closure so callers can distinguish 403 from 409.
//
// The session row is already locked when fn runs. A callback that also locks
// the space row takes that lock second. Kudos.CreateIn is the one that does.
// Space, then session, in the same transaction is the cycle that order avoids.
func (s *Sessions) WithActiveSession(ctx context.Context, id, actorID string, facilitatorOnly bool, fn func(pgx.Tx, Session) error) error {
	return s.withLockedSession(ctx, id, actorID, facilitatorOnly, true, fn)
}

func (s *Sessions) SetEnded(ctx context.Context, id, actorID string, ended bool) error {
	return s.withLockedSession(ctx, id, actorID, true, false, func(tx pgx.Tx, _ Session) error {
		// The ended_at predicate is what makes this idempotent: a retried or
		// double-clicked DELETE must not move the recorded end time forward,
		// bump the version, or broadcast a second time. Under the row lock, so
		// two concurrent closes cannot both see it as open.
		var q string
		if ended {
			q = "update sessions set ended_at = now(), version = version + 1 where id = $1 and ended_at is null"
		} else {
			q = "update sessions set ended_at = null, version = version + 1 where id = $1 and ended_at is not null"
		}
		if _, err := tx.Exec(ctx, q, id); err != nil {
			return err
		}
		if !ended {
			return nil
		}
		// A scheduled async standup's trend day is counted as it ends, in this
		// transaction. A no-op for every other session, and for one already
		// counted: a reopen and a second end never recount it.
		return FreezeEndedTrendDays(ctx, tx, []string{id})
	})
}

func (s *Sessions) TransferFacilitator(ctx context.Context, id, actorID, toUserID string) error {
	return s.withLockedSession(ctx, id, actorID, true, false, func(tx pgx.Tx, sess Session) error {
		if toUserID == sess.FacilitatorID {
			return nil
		}
		var member bool
		if err := tx.QueryRow(ctx,
			"select exists (select 1 from members where space_id = $1 and user_id = $2)",
			sess.SpaceID, toUserID).Scan(&member); err != nil {
			return err
		}
		if !member {
			return ErrNotEligible
		}
		_, err := tx.Exec(ctx, `
			update sessions set facilitator_id = $2, facilitator_seen_at = now(), version = version + 1
			where id = $1`, id, toUserID)
		return err
	})
}

// ClaimFacilitator succeeds only when the current facilitator has not been seen
// within the grace period. The conditional UPDATE serializes concurrent claims:
// exactly one wins.
//
// A link-bound identity is excluded in the statement itself, behind the
// middleware that already refuses it: seizing an idle room is the escalation a
// signed link most obviously invites, so it is refused twice.
func (s *Sessions) ClaimFacilitator(ctx context.Context, id, claimerID string) error {
	tag, err := s.Pool.Exec(ctx, `
		update sessions set facilitator_id = $2, facilitator_seen_at = now(), version = version + 1
		where id = $1 and facilitator_id <> $2 and facilitator_seen_at < now() - $3::interval
		  and exists (select 1 from users u where u.id = $2 and u.link_id is null)`,
		id, claimerID, FacilitatorGrace)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotEligible
	}
	return nil
}

// TouchFacilitatorSeen records liveness; called on WS connect and every pong
// from the facilitator's connection.
func (s *Sessions) TouchFacilitatorSeen(ctx context.Context, id, userID string) error {
	_, err := s.Pool.Exec(ctx,
		"update sessions set facilitator_seen_at = now() where id = $1 and facilitator_id = $2",
		id, userID)
	return err
}

func (s *Sessions) BumpVersion(ctx context.Context, id string) error {
	_, err := s.Pool.Exec(ctx, "update sessions set version = version + 1 where id = $1", id)
	return err
}

// BumpLiveVersion bumps a room's version only while it is open, and reports
// whether it did. It is for writes made outside the room that change what the
// room shows — a kudo answered on the wall — where an ended room has nothing
// connected to refresh and nothing to act on.
func (s *Sessions) BumpLiveVersion(ctx context.Context, id string) (bool, error) {
	tag, err := s.Pool.Exec(ctx,
		"update sessions set version = version + 1 where id = $1 and ended_at is null", id)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// Rename retitles a room. Scoped by space as well as id so a caller authorized
// for one space can never retitle a room in another by guessing its id — the
// handler's authorization is over the space, so the query must be too.
//
// The version bump is what pushes the new title to everyone already in the
// room; without it the rename would only appear on the next reload.
func (s *Sessions) Rename(ctx context.Context, id, spaceID, title string) error {
	tag, err := s.Pool.Exec(ctx,
		"update sessions set title = $3, version = version + 1 where id = $1 and space_id = $2",
		id, spaceID, title)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNoSession
	}
	return nil
}

// Delete removes a room and its kind state. Stories, standup rows and presence
// cascade from the session row, so this is the whole teardown.
//
// Scoped by space for the same reason Rename is. Deleting an already-deleted
// room reports ErrNoSession rather than succeeding quietly: unlike closing,
// this is not something a client retries blind, and a 404 is the honest answer
// when the id names nothing.
func (s *Sessions) Delete(ctx context.Context, id, spaceID string) error {
	_, err := s.DeleteReturningSuccessor(ctx, id, spaceID)
	return err
}

// DeleteReturningSuccessor captures the live room to refresh before the
// predecessor claim cascades away.
func (s *Sessions) DeleteReturningSuccessor(ctx context.Context, id, spaceID string) (string, error) {
	var next string
	err := s.Pool.QueryRow(ctx, `
        delete from sessions old where old.id=$1 and old.space_id=$2
        returning coalesce((select s.id::text from retro_predecessors p
            join sessions s on s.id=p.session_id
            where p.previous_session_id=old.id and s.space_id=old.space_id
            and s.kind=old.kind and s.kind='core.retro' and s.ended_at is null),'')`, id, spaceID).Scan(&next)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNoSession
	}
	return next, err
}

// SessionSummary is a session plus what the space page shows beside it. None
// of it is a column on sessions, so it is read alongside the row rather than
// stored on it.
type SessionSummary struct {
	Session
	// LastActivityAt is the latest moment the schema records anything
	// happening in the room, and nothing more precise than that:
	//
	//   - an ended session reads its ended_at. Every write path refuses an
	//     ended room, so nothing after the close is activity — a presence
	//     row that outlives it until the sweep is somebody looking;
	//   - an open one reads the greatest of created_at, facilitator_seen_at
	//     (bumped on the facilitator's connect and every pong),
	//     speaker_started_at (a standup's turn moving on), the newest
	//     stories.created_at, the newest standup_entries.updated_at, and the
	//     newest session_presence.seen_at (anyone's heartbeat, on any
	//     replica).
	//
	// Votes and saved estimates carry no timestamp, so casting one is visible
	// here only through the voter's own presence heartbeat.
	LastActivityAt time.Time
	// Stories and StoriesEstimated count a poker room's stories and those
	// with a saved estimate. Zero for every other kind.
	Stories          int
	StoriesEstimated int
	// Entries counts a standup's queue — its entries not skipped — and
	// EntriesAnswered those with a non-blank "today" or "blockers". Not
	// "yesterday": start() and the ready click prefill it with the person's
	// "today" from the space's previous standup (standup.yesterdayPrefill),
	// so it is non-blank before anyone has written anything in this room.
	// Only putEntry writes the other two, so they are what this session
	// actually received. This is deliberately narrower than the frozen trend
	// day's "answered", which also counts "yesterday". Zero for every other
	// kind.
	Entries                  int
	EntriesAnswered          int
	RetroNotes, RetroActions int
}

// SummariesBySpace is ListBySpace plus each room's activity and progress, in
// one statement. The newest 50 sessions are chosen first and only those are
// aggregated, so a space with a long history pays for fifty rooms and not for
// all of them; every aggregate is an index lookup on session_id
// (stories_session_idx and the primary keys of standup_entries and
// session_presence).
func (s *Sessions) SummariesBySpace(ctx context.Context, spaceID string) ([]SessionSummary, error) {
	return s.summaries(ctx, "where space_id = $1 order by created_at desc limit 50", spaceID)
}

// LiveSummaries is SummariesBySpace for the open sessions of many spaces at
// once, so the org directory pays one query for every listed space.
func (s *Sessions) LiveSummaries(ctx context.Context, spaceIDs []string) ([]SessionSummary, error) {
	return s.summaries(ctx, `where id in (select id from (
		    select id, row_number() over (partition by space_id order by created_at desc, id desc) as rn
		    from sessions where space_id = any($1::uuid[]) and ended_at is null) x
		where rn <= `+strconv.Itoa(LiveSessionsPerSpace)+`)`, spaceIDs)
}

// LiveSessionsPerSpace is the most open rooms LiveSummaries returns for one
// space, newest first.
const LiveSessionsPerSpace = 10

func (s *Sessions) summaries(ctx context.Context, where string, arg any) ([]SessionSummary, error) {
	rows, err := s.Pool.Query(ctx, `
		select `+prefixedSessionCols+`,
		       case when s.ended_at is not null then s.ended_at
		            else greatest(s.created_at, s.facilitator_seen_at, s.speaker_started_at,
		                          st.newest, e.newest, p.newest, r.updated_at) end,
		       st.total, st.estimated, e.total, e.answered,
               coalesce(jsonb_array_length(r.document->'cards'),0),
               coalesce(jsonb_array_length(r.document->'actionItems'),0)
		from (select `+sessionCols+`, speaker_started_at from sessions
		      `+where+`) s
        left join retro_boards r on r.session_id=s.id
		cross join lateral (
		    select count(*) filter (where planning_role='planning' and removed_at is null) as total,
		           count(*) filter (where estimate is not null and ((parent_id is null and split_revision=0) or accepted_scope_revision=scope_revision) and planning_role='planning' and removed_at is null) as estimated,
		           max(created_at) as newest
		    from stories where session_id = s.id) st
		cross join lateral (
		    select count(*) filter (where not skipped) as total,
		           count(*) filter (where not skipped and (
		               btrim(today, E' \t\r\n') <> ''
		               or btrim(blockers, E' \t\r\n') <> '')) as answered,
		           max(updated_at) as newest
		    from standup_entries where session_id = s.id) e
		cross join lateral (
		    select max(seen_at) as newest from session_presence where session_id = s.id) p
		order by s.created_at desc`, arg)
	if err != nil {
		return nil, fmt.Errorf("listing session summaries: %w", err)
	}
	defer rows.Close()
	out := []SessionSummary{}
	for rows.Next() {
		var x SessionSummary
		if err := rows.Scan(&x.ID, &x.SpaceID, &x.Kind, &x.Title, &x.Config, &x.Phase,
			&x.Revealed, &x.Version, &x.FacilitatorID, &x.FacilitatorSeenAt, &x.CreatedAt, &x.EndedAt, &x.ThrowsEnabled,
			&x.LastActivityAt, &x.Stories, &x.StoriesEstimated, &x.Entries, &x.EntriesAnswered, &x.RetroNotes, &x.RetroActions); err != nil {
			return nil, fmt.Errorf("scanning a session summary: %w", err)
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// prefixedSessionCols is sessionCols qualified by the alias s.
var prefixedSessionCols = "s." + strings.ReplaceAll(sessionCols, ", ", ", s.")

// EndedSession is a space's most recently ended room.
type EndedSession struct {
	Title   string    `json:"title"`
	EndedAt time.Time `json:"endedAt"`
}

// LastEnded is the most recently ended session of each space, keyed by space
// id, in one query. A space with none has no entry.
func (s *Sessions) LastEnded(ctx context.Context, spaceIDs []string) (map[string]EndedSession, error) {
	rows, err := s.Pool.Query(ctx, `
		select distinct on (space_id) space_id::text, title, ended_at from sessions
		where space_id = any($1::uuid[]) and ended_at is not null
		order by space_id, ended_at desc, created_at desc, id desc`, spaceIDs)
	if err != nil {
		return nil, fmt.Errorf("reading last sessions: %w", err)
	}
	defer rows.Close()
	out := map[string]EndedSession{}
	for rows.Next() {
		var id string
		var e EndedSession
		if err := rows.Scan(&id, &e.Title, &e.EndedAt); err != nil {
			return nil, fmt.Errorf("reading last sessions: %w", err)
		}
		e.EndedAt = e.EndedAt.UTC()
		out[id] = e
	}
	return out, rows.Err()
}
