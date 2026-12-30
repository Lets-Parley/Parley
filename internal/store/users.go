package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"hash/fnv"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/recovery"
)

// DefaultSessionIdleTTL and DefaultSessionMaxTTL are the lifetimes an
// instance runs with when SESSION_IDLE_TTL and SESSION_MAX_TTL are unset. Idle
// is the window a quiet session survives; max is the absolute cap measured
// from the moment the token was issued, which no amount of activity extends —
// a stolen token that keeps being used still dies.
const (
	DefaultSessionIdleTTL = 90 * 24 * time.Hour
	DefaultSessionMaxTTL  = 90 * 24 * time.Hour
)

var ErrNoUser = errors.New("no user for token")

var ErrIdentityRateLimited = errors.New("identity creation rate limited")

type IdentityRateLimitError struct {
	RetryAfter int
}

func (e *IdentityRateLimitError) Error() string { return ErrIdentityRateLimited.Error() }
func (e *IdentityRateLimitError) Unwrap() error { return ErrIdentityRateLimited }

type User struct {
	ID                 string `json:"id"`
	Name               string `json:"name"`
	NotificationSounds bool   `json:"-"`
	AnnounceThrows     bool   `json:"-"`
	// SettingsVersion rises with every settings write; see SetSettings.
	SettingsVersion int64 `json:"-"`
	// Issuer is empty for an anonymous account and names the identity provider
	// for a federated one.
	Issuer string `json:"-"`
	// Subject is the identity-provider subject for a federated account.
	Subject string `json:"-"`
	// AvatarIcon is an opaque client-side id; empty means the person has not
	// chosen one and the derived hue stands alone.
	AvatarIcon string `json:"avatarIcon"`
	// LinkSessionID names the one room a link-bound identity may take part in,
	// and is empty for every ordinary account. It is the room, not the link:
	// authorization is always asked about a session.
	LinkSessionID string `json:"-"`
}

type Users struct {
	Pool *pgxpool.Pool
	// IdleTTL and MaxTTL are the session lifetimes this instance enforces.
	// Zero means the default, so a Users built without them behaves as it did
	// before the knobs existed.
	IdleTTL time.Duration
	MaxTTL  time.Duration
}

func (s *Users) idleTTL() time.Duration {
	if s.IdleTTL <= 0 {
		return DefaultSessionIdleTTL
	}
	return s.IdleTTL
}

func (s *Users) maxTTL() time.Duration {
	if s.MaxTTL <= 0 {
		return DefaultSessionMaxTTL
	}
	return s.MaxTTL
}

type TokenSession struct {
	User      User
	ExpiresAt time.Time
	// Embedded marks a token minted through an embed handoff: participant
	// power only, whatever credential carried it.
	Embedded bool
}

func NewToken() (plain string, hash []byte) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	sum := sha256.Sum256(raw)
	return base64.RawURLEncoding.EncodeToString(raw), sum[:]
}

func HashToken(plain string) ([]byte, error) {
	raw, err := base64.RawURLEncoding.DecodeString(plain)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(raw)
	return sum[:], nil
}

func (s *Users) Create(ctx context.Context, name string, tokenHash []byte) (User, error) {
	var u User
	err := s.Pool.QueryRow(ctx,
		"insert into users (name) values ($1) returning id, name", name,
	).Scan(&u.ID, &u.Name)
	if err != nil {
		return User{}, err
	}
	_, err = s.Pool.Exec(ctx,
		"insert into session_tokens (token_hash, user_id) values ($1, $2)", tokenHash, u.ID)
	return u, err
}

// chargeIdentityBuckets spends one unit of both hourly identity budgets, or
// reports that this client has none left. Every path that mints a users row
// from an unauthenticated request goes through it: open-mode signup and link
// redemption alike, because one leaked link is otherwise an unbounded
// user-row factory.
func chargeIdentityBuckets(ctx context.Context, tx pgx.Tx, clientAddress string, perClientLimit, globalLimit int) error {
	var bucket time.Time
	var retryAfter int
	if err := tx.QueryRow(ctx, `
		select date_trunc('hour', now()),
		       greatest(1, ceil(extract(epoch from date_trunc('hour', now()) + interval '1 hour' - now())))::integer`,
	).Scan(&bucket, &retryAfter); err != nil {
		return err
	}
	digest := sha256.Sum256([]byte(clientAddress))
	var count int
	if err := tx.QueryRow(ctx, `
		insert into identity_creation_buckets (bucket_start, client_digest, count)
		values ($1, $2, 1)
		on conflict (bucket_start, client_digest) do update
		set count = identity_creation_buckets.count + 1
		where identity_creation_buckets.count < $3
		returning count`, bucket, digest[:], perClientLimit).Scan(&count); errors.Is(err, pgx.ErrNoRows) {
		return &IdentityRateLimitError{RetryAfter: retryAfter}
	} else if err != nil {
		return err
	}
	if err := tx.QueryRow(ctx, `
		insert into identity_creation_global_buckets (bucket_start, count)
		values ($1, 1)
		on conflict (bucket_start) do update
		set count = identity_creation_global_buckets.count + 1
		where identity_creation_global_buckets.count < $2
		returning count`, bucket, globalLimit).Scan(&count); errors.Is(err, pgx.ErrNoRows) {
		return &IdentityRateLimitError{RetryAfter: retryAfter}
	} else if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "delete from identity_creation_buckets where bucket_start < $1::timestamptz - interval '1 hour'", bucket); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "delete from identity_creation_global_buckets where bucket_start < $1::timestamptz - interval '1 hour'", bucket)
	return err
}

func (s *Users) CreateOpen(ctx context.Context, name string, tokenHash []byte, clientAddress string, perClientLimit, globalLimit int) (User, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback(ctx)

	if err := chargeIdentityBuckets(ctx, tx, clientAddress, perClientLimit, globalLimit); err != nil {
		return User{}, err
	}

	var u User
	if err := tx.QueryRow(ctx,
		"insert into users (name) values ($1) returning id, name", name,
	).Scan(&u.ID, &u.Name); err != nil {
		return User{}, err
	}
	if _, err := tx.Exec(ctx,
		"insert into session_tokens (token_hash, user_id) values ($1, $2)", tokenHash, u.ID); err != nil {
		return User{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return User{}, err
	}
	return u, nil
}

// UpsertFederated finds or creates the user behind an (issuer, subject) pair and
// opens a session for them. The name is refreshed from the provider on every
// sign-in: the IdP owns it in this mode, so a rename there follows the person
// here rather than leaving a stale label on the roster.
func (s *Users) UpsertFederated(ctx context.Context, issuer, subject, name string, tokenHash []byte) (User, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback(ctx)

	var u User
	// The conflict target is the partial index, so this can only ever match
	// another federated row — never an anonymous one.
	if err := tx.QueryRow(ctx, `
		insert into users (name, issuer, subject) values ($1, $2, $3)
		on conflict (issuer, subject) where issuer <> ''
		do update set name = excluded.name
		returning id, name, avatar_icon, notification_sounds, announce_throws`,
		name, issuer, subject,
	).Scan(&u.ID, &u.Name, &u.AvatarIcon, &u.NotificationSounds, &u.AnnounceThrows); err != nil {
		return User{}, err
	}
	if _, err := tx.Exec(ctx,
		"insert into session_tokens (token_hash, user_id) values ($1, $2)", tokenHash, u.ID); err != nil {
		return User{}, err
	}
	return u, tx.Commit(ctx)
}

// ByToken resolves a token hash to its user, refusing idle-expired tokens and
// touching last_used_at so active sessions never expire.
func (s *Users) ByToken(ctx context.Context, tokenHash []byte) (User, error) {
	sess, err := s.ResolveToken(ctx, tokenHash, true)
	return sess.User, err
}

// linkSessionExpr resolves a token's user to the one room its link binds it
// to, or the empty string for every ordinary account. It is written as a
// subquery rather than a join so ResolveToken stays a single-row lookup.
const linkSessionExpr = `coalesce((select l.session_id::text from session_links l
	          where l.id = (select link_id from users where id = user_id)), '')`

// tokenExpiryExpr is the earliest of the rolling idle window, the absolute
// lifetime measured from issue, and the token's own expiry, which only a
// redeemed link sets. Null there means no per-token expiry, so the two
// instance-wide lifetimes stand alone.
const tokenExpiryExpr = `least(last_used_at + $2::interval, created_at + $3::interval, coalesce(expires_at, 'infinity'::timestamptz))`

// tokenLiveClause is the whole definition of a usable token, and both
// ResolveToken and TokenExpiry must apply it: an absolute expiry that only one
// of them honored would leave a lapsed link either answering requests or
// holding a socket.
const tokenLiveClause = `token_hash = $1 and last_used_at > now() - $2::interval
		  and created_at > now() - $3::interval
		  and (expires_at is null or expires_at > now())`

const resolveTokenColumns = `user_id,
	          (select name from users where id = user_id),
	          (select issuer from users where id = user_id),
	          (select subject from users where id = user_id),
	          (select avatar_icon from users where id = user_id),
	          (select notification_sounds from users where id = user_id),
	          (select announce_throws from users where id = user_id),
	          (select settings_version from users where id = user_id),
	          ` + linkSessionExpr + `,
	          ` + tokenExpiryExpr + `,
	          embedded`

// ResolveToken resolves a valid token and returns the resulting idle expiry so
// long-lived transports can enforce the same session lifetime.
//
// touch says whether resolving counts as user activity and so renews the idle
// window. It must be false for a request the CSRF guard waves through: that
// guard exempts GET on the grounds that a GET changes nothing, so a touching
// GET would hand any third-party page a way to renew a victim's idle window
// forever with one <img src> per visit — and to drive unbounded writes against
// session_tokens. A read-only resolve still refuses an already-expired token,
// so nothing about expiry or revocation is relaxed; only the renewal is
// withheld.
func (s *Users) ResolveToken(ctx context.Context, tokenHash []byte, touch bool) (TokenSession, error) {
	sql := `select ` + resolveTokenColumns + `
		from session_tokens
		where ` + tokenLiveClause
	if touch {
		sql = `update session_tokens set last_used_at = now()
		where ` + tokenLiveClause + `
		returning ` + resolveTokenColumns
	}

	var u User
	var expiresAt time.Time
	var embedded bool
	err := s.Pool.QueryRow(ctx, sql, tokenHash, s.idleTTL(), s.maxTTL()).
		Scan(&u.ID, &u.Name, &u.Issuer, &u.Subject, &u.AvatarIcon, &u.NotificationSounds, &u.AnnounceThrows, &u.SettingsVersion, &u.LinkSessionID, &expiresAt, &embedded)
	if errors.Is(err, pgx.ErrNoRows) {
		return TokenSession{}, ErrNoUser
	}
	return TokenSession{User: u, ExpiresAt: expiresAt, Embedded: embedded}, err
}

// TokenExpiry checks shared-store validity without counting the check itself as
// user activity. HTTP requests refresh the idle window; an idle WebSocket does
// not keep its own session alive indefinitely.
func (s *Users) TokenExpiry(ctx context.Context, tokenHash []byte) (time.Time, error) {
	var expiresAt time.Time
	err := s.Pool.QueryRow(ctx, `
		select `+tokenExpiryExpr+`
		from session_tokens
		where `+tokenLiveClause,
		tokenHash, s.idleTTL(), s.maxTTL(),
	).Scan(&expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, ErrNoUser
	}
	return expiresAt, err
}

// SweepExpiredTokens deletes the token rows this instance's lifetimes have
// already made unusable. Without it the table only grows: a row stops
// resolving the moment it lapses, but nothing ever removes it, so a busy
// instance accumulates dead credential hashes indefinitely.
//
// The predicate is the complement of tokenLiveClause, and must stay that way:
// a sweep looser than the resolve rule would delete sessions people are still
// using.
//
// The delete is batched because the first pass on an instance that has been
// running since before these lifetimes existed can match the whole table: one
// unbounded statement would hold row locks over every dead session and write
// the lot in a single transaction. Batches of sweepBatchSize keep each
// transaction short, and the loop runs until a pass comes back short, so a
// backlog of any size still drains in one call.
func (s *Users) SweepExpiredTokens(ctx context.Context) (int64, error) {
	var total int64
	for {
		tag, err := s.Pool.Exec(ctx, `
			delete from session_tokens
			where ctid = any (array(
				select ctid from session_tokens
				where last_used_at <= now() - $1::interval
				   or created_at <= now() - $2::interval
				   or (expires_at is not null and expires_at <= now())
				limit $3))`,
			s.idleTTL(), s.maxTTL(), sweepBatchSize)
		if err != nil {
			return total, fmt.Errorf("sweeping expired session tokens: %w", err)
		}
		total += tag.RowsAffected()
		if tag.RowsAffected() < sweepBatchSize {
			// Handoffs live five minutes, so the backlog is always small.
			if _, err := s.Pool.Exec(ctx, "delete from embed_handoffs where expires_at <= now()"); err != nil {
				return total, fmt.Errorf("sweeping expired embed handoffs: %w", err)
			}
			if err := eraseDeletedBoardText(ctx, s.Pool); err != nil {
				return total, err
			}
			return total, nil
		}
	}
}

// sweepBatchSize is how many rows one sweep statement may delete. Small
// enough that a pass is a short transaction, large enough that a realistic
// backlog drains in a handful of round trips.
const sweepBatchSize = 1000

// RunSessionSweep sweeps expired session tokens on a ticker until ctx is done.
// A panic in the pass is recovered and retried on the next tick rather than
// taking the process down with it.
func (s *Users) RunSessionSweep(ctx context.Context, every time.Duration, log *slog.Logger) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		s.sweepOnce(ctx, log)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Users) sweepOnce(ctx context.Context, log *slog.Logger) {
	defer recovery.Handle("session token sweep")
	deleted, err := s.SweepExpiredTokens(ctx)
	if err != nil {
		if ctx.Err() == nil && log != nil {
			log.Error("session token sweep failed; will retry on the next tick", "error", err)
		}
		return
	}
	if deleted > 0 && log != nil {
		log.Info("session token sweep", "tokens_deleted", deleted)
	}
}

// Rename updates the user's name and rotates their token: the old token row is
// replaced by newTokenHash in one transaction.
//
// The new row inherits the old row's created_at and expires_at rather than
// taking fresh ones. Renaming is not re-authentication, so it must not restart
// the absolute SESSION_MAX_TTL clock: a row minted with created_at = now() on
// every rename would let whoever holds a stolen token keep it alive forever by
// POSTing /me in a loop, and would likewise wipe the redeemed link's own
// expiry. Only the secret changes; both deadlines carry forward.
//
// The old row is selected for update on both token_hash and user_id. If it is
// already gone — a concurrent rename deleted it, a sweep collected it — the
// transaction fails rather than inserting a session on a fresh clock.
func (s *Users) Rename(ctx context.Context, userID, name string, oldTokenHash, newTokenHash []byte) (User, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback(ctx)

	var locked bool
	err = tx.QueryRow(ctx, `
		select true
		from session_tokens
		where token_hash = $1 and user_id = $2
		for update`,
		oldTokenHash, userID,
	).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNoUser
	}
	if err != nil {
		return User{}, err
	}

	var u User
	if err := tx.QueryRow(ctx,
		"update users set name = $2 where id = $1 returning id, name, avatar_icon, notification_sounds, announce_throws, settings_version",
		userID, name,
	).Scan(&u.ID, &u.Name, &u.AvatarIcon, &u.NotificationSounds, &u.AnnounceThrows, &u.SettingsVersion); err != nil {
		return User{}, err
	}
	// The replacement is copied from the old row in the statement itself, so
	// it inherits everything that bounds that token — its clock, its absolute
	// expiry and whether it is embedded — without any of it passing through
	// Go. A rotation that dropped one would be a way to widen a session.
	if _, err := tx.Exec(ctx, `
		insert into session_tokens (token_hash, user_id, created_at, expires_at, embedded)
		select $1, user_id, created_at, expires_at, embedded
		from session_tokens
		where token_hash = $2 and user_id = $3`,
		newTokenHash, oldTokenHash, u.ID); err != nil {
		return User{}, err
	}
	if _, err := tx.Exec(ctx,
		"delete from session_tokens where token_hash = $1 and user_id = $2", oldTokenHash, userID); err != nil {
		return User{}, err
	}
	return u, tx.Commit(ctx)
}

// SetSettings writes every given setting in one statement, leaving nil ones as
// they are, and returns both as saved with their settings version. The
// users_settings_version trigger bumps that version when a value changes.
func (s *Users) SetSettings(ctx context.Context, userID string, sounds, announce *bool) (User, error) {
	u := User{ID: userID}
	err := s.Pool.QueryRow(ctx, `update users
		set notification_sounds = coalesce($2, notification_sounds), announce_throws = coalesce($3, announce_throws)
		where id = $1 returning notification_sounds, announce_throws, settings_version`, userID, sounds, announce).
		Scan(&u.NotificationSounds, &u.AnnounceThrows, &u.SettingsVersion)
	return u, err
}

// SetAvatar stores the chosen icon and reports whether the row actually
// changed, so a caller can skip the work a no-op write would trigger. The id
// is validated at the API boundary; this only bounds its length, which the
// column check enforces anyway.
//
// avatar_accessory is deliberately absent: accessories were removed with the
// portrait tier, and the column is left in place, unwritten and unread, until
// a migration drops it.
func (s *Users) SetAvatar(ctx context.Context, userID, icon string) (bool, error) {
	tag, err := s.Pool.Exec(ctx, `
		update users set avatar_icon = $2
		where id = $1 and avatar_icon is distinct from $2`,
		userID, icon)
	if err != nil {
		return false, fmt.Errorf("setting avatar: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

func (s *Users) DeleteToken(ctx context.Context, tokenHash []byte) error {
	_, err := s.Pool.Exec(ctx, "delete from session_tokens where token_hash = $1", tokenHash)
	return err
}

// AvatarHue derives a stable hue (0-359) from a user id; clients render the
// avatar from it so every surface shows the same color per person.
func AvatarHue(userID string) int {
	h := fnv.New32a()
	h.Write([]byte(userID))
	return int(h.Sum32() % 360)
}

// CreateForLink mints the ordinary users row behind a redeemed link, flagged
// link-bound, and opens a session for it whose token dies with the link. It
// spends an hourly identity budget of its own, and the shared global one:
// without that, one leaked link is an unbounded user-row factory.
//
// The redemption count is incremented under the same conditional predicate
// ByToken reads, inside this transaction, so concurrent redemptions of the
// last remaining slot cannot both win.
func (s *Users) CreateForLink(ctx context.Context, name, linkID string, tokenHash []byte, expiresAt time.Time, redemptionCap int, clientAddress string, perClientLimit, globalLimit int) (User, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback(ctx)

	// Redemption gets its own per-address bucket — the "link|" namespace — so a
	// whole team behind one NAT can reach the redemption cap without spending
	// the open-signup budget for that address, and without being blocked by it.
	// The global bucket is shared: one leaked link is still not an unbounded
	// user-row factory.
	if err := chargeIdentityBuckets(ctx, tx, "link|"+clientAddress, perClientLimit, globalLimit); err != nil {
		return User{}, err
	}

	tag, err := tx.Exec(ctx,
		"update session_links set redemptions = redemptions + 1 where id = $1 and "+liveLink,
		linkID, redemptionCap)
	if err != nil {
		return User{}, fmt.Errorf("counting a link redemption: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, ErrNoLink
	}

	var u User
	if err := tx.QueryRow(ctx,
		"insert into users (name, link_id) values ($1, $2) returning id, name, avatar_icon",
		name, linkID,
	).Scan(&u.ID, &u.Name, &u.AvatarIcon); err != nil {
		return User{}, fmt.Errorf("creating a link identity: %w", err)
	}
	if _, err := tx.Exec(ctx,
		"insert into session_tokens (token_hash, user_id, expires_at) values ($1, $2, $3)",
		tokenHash, u.ID, expiresAt); err != nil {
		return User{}, fmt.Errorf("opening a link session: %w", err)
	}
	return u, tx.Commit(ctx)
}
