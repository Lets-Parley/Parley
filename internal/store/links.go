package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// One fixed lifetime and one fixed redemption cap, both server constants.
// There is no per-link chooser: the precedent here is tokenIdleExpiry, and a
// facilitator handing out a link has no better idea of the right number than
// the server does.
const (
	LinkLifetime      = 24 * time.Hour
	LinkRedemptionCap = 25
)

var ErrNoLink = errors.New("no such link")

// ErrNotLinkManager means the caller is no longer the room's facilitator or an
// owner of its space by the time the write runs.
var ErrNotLinkManager = errors.New("not the facilitator or a space owner")

// authorizeLinkManager rechecks, inside the write transaction, that actorID is
// still a member of the session's space and is either its facilitator or an
// owner. It follows Parley's lock order, session row before space row (the
// order kudos and scheduled rollover use), and never waits on a lock while it
// holds one. The first lock, the session row, may wait: a mint takes it for
// update (holding the per-room cap), a revoke for share (so a facilitator
// transfer cannot commit between the check and the write, and a room deletion
// cannot cascade under it). The space row (key share) and the caller's member
// row (share) then follow with NOWAIT. Any contention there fails with
// lock_not_available (55P03), which the API answers as a retryable 503, so a
// link write never joins a lock cycle with kudos, rollover, space deletion,
// custody edits or membership changes. It must be the transaction's first
// statement: it sets a 2s lock_timeout for the rest of the transaction, so the
// session wait and revoke's later waits (a redemption holding the link row,
// token and voter deletes) also end in 55P03 instead of holding a pool
// connection and the session lock. A missing space, session or member row is
// ErrNoSession, the same answer a non-member gets. A mint into a room that
// closed while it waited is ErrSessionEnded.
func authorizeLinkManager(ctx context.Context, tx pgx.Tx, sessionID, actorID string, mint bool) error {
	if _, err := tx.Exec(ctx, "set local lock_timeout = '2s'"); err != nil {
		return fmt.Errorf("setting lock timeout: %w", err)
	}
	sessionQuery := "select space_id, facilitator_id, ended_at from sessions where id = $1 for share"
	if mint {
		sessionQuery = "select space_id, facilitator_id, ended_at from sessions where id = $1 for update"
	}
	var spaceID, facilitatorID string
	var endedAt *time.Time
	err := tx.QueryRow(ctx, sessionQuery, sessionID).Scan(&spaceID, &facilitatorID, &endedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNoSession
	}
	if err != nil {
		return fmt.Errorf("locking the session: %w", err)
	}
	if mint && endedAt != nil {
		return ErrSessionEnded
	}
	err = tx.QueryRow(ctx, "select 1 from spaces where id = $1 for key share nowait", spaceID).Scan(new(int))
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNoSession
	}
	if err != nil {
		return fmt.Errorf("locking the space: %w", err)
	}
	var role string
	err = tx.QueryRow(ctx,
		"select role from members where space_id = $1 and user_id = $2 for share nowait",
		spaceID, actorID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNoSession
	}
	if err != nil {
		return fmt.Errorf("reading member role: %w", err)
	}
	if facilitatorID != actorID && role != RoleOwner {
		return ErrNotLinkManager
	}
	return nil
}

// SessionLink is a link as anyone but its minter ever sees it: the token is
// absent by construction, so no list response or broadcast state can leak one.
type SessionLink struct {
	ID          string     `json:"id"`
	SessionID   string     `json:"sessionId"`
	CreatedBy   string     `json:"createdBy"`
	ExpiresAt   time.Time  `json:"expiresAt"`
	RevokedAt   *time.Time `json:"revokedAt"`
	Redemptions int        `json:"redemptions"`
	CreatedAt   time.Time  `json:"createdAt"`
}

type Links struct {
	Pool *pgxpool.Pool
}

const linkCols = "id, session_id, created_by, expires_at, revoked_at, redemptions, created_at"

func scanLink(row pgx.Row) (SessionLink, error) {
	var l SessionLink
	err := row.Scan(&l.ID, &l.SessionID, &l.CreatedBy, &l.ExpiresAt, &l.RevokedAt, &l.Redemptions, &l.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return SessionLink{}, ErrNoLink
	}
	return l, err
}

// Create mints a link, refusing once the session already holds limit live
// ones. The cap counts live links rather than the whole history: link rows are
// never deleted, so counting every row a room ever minted would let one
// afternoon exhaust it permanently, and revoking a link would not give the
// slot back.
func (s *Links) Create(ctx context.Context, sessionID, createdBy string, tokenHash []byte, expiresAt time.Time, limit int) (SessionLink, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return SessionLink{}, err
	}
	defer tx.Rollback(ctx)
	// The recheck locks the room so two concurrent mints cannot both read a
	// count one under the cap and both insert.
	if err := authorizeLinkManager(ctx, tx, sessionID, createdBy, true); err != nil {
		return SessionLink{}, err
	}
	var count int
	if err := tx.QueryRow(ctx,
		"select count(*) from session_links where session_id = $1 and revoked_at is null and expires_at > now()",
		sessionID).Scan(&count); err != nil {
		return SessionLink{}, fmt.Errorf("counting live links: %w", err)
	}
	if count >= limit {
		return SessionLink{}, ErrQuotaExceeded
	}
	link, err := scanLink(tx.QueryRow(ctx,
		"insert into session_links (session_id, created_by, token_hash, expires_at) values ($1, $2, $3, $4) returning "+linkCols,
		sessionID, createdBy, tokenHash, expiresAt))
	if err != nil {
		return SessionLink{}, fmt.Errorf("creating a session link: %w", err)
	}
	return link, tx.Commit(ctx)
}

// liveLink is what makes a link redeemable. Every statement that asks reads
// this one predicate, with the redemption cap as $2.
const liveLink = "revoked_at is null and expires_at > now() and redemptions < $2"

// ByToken resolves a token digest to a live link: unrevoked, unexpired and
// still under the redemption cap. Anything else is ErrNoLink — a holder learns
// only that their link does not work, never why.
func (s *Links) ByToken(ctx context.Context, tokenHash []byte, redemptionCap int) (SessionLink, error) {
	return scanLink(s.Pool.QueryRow(ctx,
		"select "+linkCols+" from session_links "+
			"where token_hash = $1 and "+liveLink,
		tokenHash, redemptionCap))
}

// PreviewTitle reads the title of the room a live link opens, and writes
// nothing. An ended room is ErrNoLink like any dead link. It stays one
// statement, so every refusal does the same work.
func (s *Links) PreviewTitle(ctx context.Context, tokenHash []byte, redemptionCap int) (string, error) {
	var title string
	err := s.Pool.QueryRow(ctx,
		"select title from sessions where ended_at is null and id = "+
			"(select session_id from session_links where token_hash = $1 and "+liveLink+")",
		tokenHash, redemptionCap).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNoLink
	}
	return title, err
}

func (s *Links) ListForSession(ctx context.Context, sessionID string) ([]SessionLink, error) {
	rows, err := s.Pool.Query(ctx,
		"select "+linkCols+" from session_links where session_id = $1 order by created_at desc", sessionID)
	if err != nil {
		return nil, fmt.Errorf("listing session links: %w", err)
	}
	defer rows.Close()
	out := []SessionLink{}
	for rows.Next() {
		l, err := scanLink(rows)
		if err != nil {
			return nil, fmt.Errorf("scanning a session link: %w", err)
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// Revoke is idempotent: revoking an already-revoked link succeeds and leaves
// the original revoked_at alone. A link belonging to another room is ErrNoLink
// rather than a silent no-op, so a mistyped id cannot read as success.
// It also deletes the session tokens of everyone who redeemed the link, and
// hands their digests back so the caller can sever the sockets they are
// holding — revocation that only stops future redemptions would leave the
// people already inside there until their tokens expired. The users themselves
// stay: their votes and updates belong to the meeting.
func (s *Links) Revoke(ctx context.Context, sessionID, actorID, linkID string) ([][]byte, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err := authorizeLinkManager(ctx, tx, sessionID, actorID, false); err != nil {
		return nil, err
	}

	tag, err := tx.Exec(ctx,
		"update session_links set revoked_at = coalesce(revoked_at, now()) where id = $1 and session_id = $2",
		linkID, sessionID)
	// A malformed id is simply not a link here, not a server error.
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "22P02" {
		return nil, ErrNoLink
	}
	if err != nil {
		return nil, fmt.Errorf("revoking a session link: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNoLink
	}

	rows, err := tx.Query(ctx, `
		delete from session_tokens
		where user_id in (select id from users where link_id = $1)
		returning token_hash`, linkID)
	if err != nil {
		return nil, fmt.Errorf("closing the link's sessions: %w", err)
	}
	var hashes [][]byte
	for rows.Next() {
		var hash []byte
		if err := rows.Scan(&hash); err != nil {
			rows.Close()
			return nil, fmt.Errorf("scanning a revoked token: %w", err)
		}
		hashes = append(hashes, hash)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("closing the link's sessions: %w", err)
	}
	// Same reason RemoveMember prunes round_voters: a revoked guest can never
	// cast, so an open round must stop waiting for them without the vote path
	// re-deriving eligibility.
	if _, err := tx.Exec(ctx, `
		delete from round_voters rv
		using users u, stories st
		where rv.user_id = u.id and u.link_id = $1
		and rv.story_id = st.id and st.session_id = $2`, linkID, sessionID); err != nil {
		return nil, fmt.Errorf("dropping the link's guests from open rounds: %w", err)
	}
	return hashes, tx.Commit(ctx)
}
