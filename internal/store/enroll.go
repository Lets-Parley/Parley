package store

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// EnrollTarget is what the enroll route needs about a space and its org,
// resolved from the two URL slugs in one query (the BySlugInOrg posture).
type EnrollTarget struct {
	Space Space
	Org   Org
	// SelfService is an org with no claim value that is not the default org.
	SelfService bool
	// InvitesEnroll is the org admin's switch for a claimed or default org.
	InvitesEnroll bool
}

// EnrollTargetBySlugs resolves an org slug and a space slug together. A
// missing org, a space in another org and a slug that exists nowhere all
// report ErrNoSpace after the same single query.
func (s *Spaces) EnrollTargetBySlugs(ctx context.Context, orgSlug, slug string) (EnrollTarget, error) {
	var t EnrollTarget
	err := s.Pool.QueryRow(ctx, `
		select sp.id, sp.slug, sp.name, sp.passcode, sp.visibility,
		       o.id, o.slug, o.name, o.claim_value is null and o.slug <> 'default', o.invites_enroll
		from spaces sp join orgs o on o.id = sp.org_id
		where o.slug = $1 and sp.slug = $2`, orgSlug, slug,
	).Scan(&t.Space.ID, &t.Space.Slug, &t.Space.Name, &t.Space.Passcode, &t.Space.Visibility,
		&t.Org.ID, &t.Org.Slug, &t.Org.Name, &t.SelfService, &t.InvitesEnroll)
	if errors.Is(err, pgx.ErrNoRows) {
		return EnrollTarget{}, ErrNoSpace
	}
	return t, err
}

// EnrollInput is one enrollment attempt. Exactly one credential applies:
// HandleHash when the caller brought a handle, otherwise a passcode the
// caller already checked, whose strength is CodeEnrolls.
type EnrollInput struct {
	Target     EnrollTarget
	UserID     string
	HandleHash []byte
	// CodeEnrolls is whether a checked passcode may enroll (eight characters).
	CodeEnrolls bool
	// OrgEnrolls is whether this org takes invite enrollment at all.
	OrgEnrolls bool
	// Detail is the audit detail. It never carries the code or the handle.
	Detail string
	// CapLimit enrollments per org per CapWindow.
	CapLimit  int
	CapWindow time.Duration
}

// EnrollOutcome is how an attempt ended.
type EnrollOutcome int

const (
	// EnrollBadHandle: the handle was unknown, spent, expired or for another
	// space. Nothing was written; the caller falls back to the passcode.
	EnrollBadHandle EnrollOutcome = iota
	// EnrollRefused: the org does not enroll from this credential, or the
	// caller is revoked or a link guest. The handle is spent.
	EnrollRefused
	// EnrollCapped: the org's hourly cap is spent. Nothing was written.
	EnrollCapped
	// EnrollJoined: the caller is an org member and a member of the space.
	EnrollJoined
	// EnrollAlreadyMember: the caller already belonged to the org; they were
	// seated in the space and nothing was enrolled.
	EnrollAlreadyMember
)

var errRollback = errors.New("rollback")

// Enroll admits someone into a space and, when the credential and the org
// allow it, into the space's org, in one transaction.
//
// Order matters. The credential is checked first, so only a holder of a valid
// code or handle learns anything about the org. A refusal spends the handle
// and charges nothing. The cap is checked and charged in one upsert, and a 429
// rolls the whole transaction back, so the handle survives and the cap is only
// ever charged by an enrollment that commits.
//
// Membership is GrantMember-shaped: an existing row is never touched, so a
// revoked one stays revoked. The insert also requires users.link_id is null,
// a second lock behind the route's link-guest refusal. The space seat
// requires an unrevoked org_members row locked for share, so a revoke racing
// this transaction either lands first (and the seat is refused) or waits.
func (s *Spaces) Enroll(ctx context.Context, in EnrollInput) (EnrollOutcome, error) {
	out := EnrollBadHandle
	err := pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error {
		t := in.Target
		credentialEnrolls := in.CodeEnrolls
		// The space row comes first, as in Join, revoke and every passcode
		// writer: without it the members insert's key share on the space
		// is taken last and a space delete holding that row deadlocks.
		var locked string
		if err := tx.QueryRow(ctx, "select id from spaces where id = $1 for no key update", t.Space.ID).Scan(&locked); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				out = EnrollBadHandle
				return errRollback
			}
			return fmt.Errorf("locking the space: %w", err)
		}
		if in.HandleHash != nil {
			err := tx.QueryRow(ctx, `
				select enrolls from space_invite_handles
				where token_hash = $1 and space_id = $2 and expires_at > now()
				for update`, in.HandleHash, t.Space.ID).Scan(&credentialEnrolls)
			if errors.Is(err, pgx.ErrNoRows) {
				out = EnrollBadHandle
				return errRollback
			}
			if err != nil {
				return fmt.Errorf("reading an invite handle: %w", err)
			}
		}
		spend := func() error {
			if in.HandleHash == nil {
				return nil
			}
			_, err := tx.Exec(ctx, "delete from space_invite_handles where token_hash = $1", in.HandleHash)
			return err
		}

		member, revoked, err := lockOrgMember(ctx, tx, t.Org.ID, in.UserID)
		if err != nil {
			return err
		}
		if member && !revoked {
			if err := spend(); err != nil {
				return err
			}
			if err := seat(ctx, tx, t, in.UserID); err != nil {
				return err
			}
			out = EnrollAlreadyMember
			return nil
		}
		if revoked || !credentialEnrolls || !in.OrgEnrolls {
			out = EnrollRefused
			return spend()
		}

		if out, err = enrollOrgMember(ctx, tx, t.Org.ID, in.UserID, in.CapLimit, in.CapWindow); err != nil {
			return err
		}
		if err := spend(); err != nil {
			return err
		}
		if err := seat(ctx, tx, t, in.UserID); err != nil {
			return err
		}
		if out == EnrollAlreadyMember {
			return nil
		}
		if _, err := tx.Exec(ctx, `
			insert into org_audit_log (org_id, org_slug, space_id, space_slug, actor_id, action, detail)
			values ($1, $2, $3, $4, $5, 'member.enroll', $6)`,
			t.Org.ID, t.Org.Slug, t.Space.ID, t.Space.Slug, in.UserID, in.Detail); err != nil {
			return fmt.Errorf("writing the enrollment audit: %w", err)
		}
		return nil
	})
	if errors.Is(err, errRollback) || errors.Is(err, errNotSeated) {
		if errors.Is(err, errNotSeated) {
			out = EnrollRefused
		}
		return out, nil
	}
	if err != nil {
		return EnrollRefused, err
	}
	return out, nil
}

// lockOrgMember reads and locks a person's org_members row, revoked or not.
func lockOrgMember(ctx context.Context, tx pgx.Tx, orgID, userID string) (member, revoked bool, err error) {
	err = tx.QueryRow(ctx,
		"select revoked_at is not null from org_members where org_id = $1 and user_id = $2 for update",
		orgID, userID).Scan(&revoked)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, fmt.Errorf("reading the org membership: %w", err)
	}
	return true, revoked, nil
}

// enrollOrgMember charges the org's hourly cap and inserts the membership, for
// a space invite and an org invite alike. Someone enrolled by another invite in
// the meantime is EnrollAlreadyMember, with the charge given back. A refusal
// comes with errRollback, so only an enrollment that commits is ever charged.
func enrollOrgMember(ctx context.Context, tx pgx.Tx, orgID, userID string, capLimit int, capWindow time.Duration) (EnrollOutcome, error) {
	var charged int
	err := tx.QueryRow(ctx, `
		insert into passcode_attempts (client_digest, attempts, window_start)
		values ($1, 1, now())
		on conflict (client_digest) do update
		set attempts = case when passcode_attempts.window_start <= now() - make_interval(secs => $3) then 1
		                    else passcode_attempts.attempts + 1 end,
		    window_start = case when passcode_attempts.window_start <= now() - make_interval(secs => $3) then now()
		                        else passcode_attempts.window_start end
		where passcode_attempts.attempts < $2 or passcode_attempts.window_start <= now() - make_interval(secs => $3)
		returning attempts`,
		EnrollCapDigest(orgID), capLimit, capWindow.Seconds()).Scan(&charged)
	if errors.Is(err, pgx.ErrNoRows) {
		return EnrollCapped, errRollback
	}
	if err != nil {
		return EnrollRefused, fmt.Errorf("charging the enrollment cap: %w", err)
	}
	tag, err := tx.Exec(ctx, `
		insert into org_members (org_id, user_id, role, enrolled_via)
		select $1, u.id, 'member', 'invite' from users u where u.id = $2 and u.link_id is null
		on conflict (org_id, user_id) do nothing`, orgID, userID)
	if err != nil {
		return EnrollRefused, fmt.Errorf("enrolling an org member: %w", err)
	}
	if tag.RowsAffected() != 1 {
		// A link guest, or a row that appeared since lockOrgMember.
		member, revoked, err := lockOrgMember(ctx, tx, orgID, userID)
		if err != nil {
			return EnrollRefused, err
		}
		if !member || revoked {
			return EnrollRefused, errRollback
		}
		if _, err := tx.Exec(ctx, "update passcode_attempts set attempts = attempts - 1 where client_digest = $1", EnrollCapDigest(orgID)); err != nil {
			return EnrollRefused, fmt.Errorf("returning the enrollment cap charge: %w", err)
		}
		return EnrollAlreadyMember, nil
	}
	return EnrollJoined, nil
}

var errNotSeated = errors.New("no unrevoked org membership")

// seat adds the space membership, but only over an unrevoked org membership
// locked for share.
func seat(ctx context.Context, tx pgx.Tx, t EnrollTarget, userID string) error {
	err := tx.QueryRow(ctx,
		"select 1 from org_members where org_id = $1 and user_id = $2 and revoked_at is null for share",
		t.Org.ID, userID).Scan(new(int))
	if errors.Is(err, pgx.ErrNoRows) {
		return errNotSeated
	}
	if err != nil {
		return fmt.Errorf("locking the org membership: %w", err)
	}
	_, err = tx.Exec(ctx, `
		insert into members (space_id, user_id) values ($1, $2)
		on conflict (space_id, user_id) do update set last_seen_at = now()`,
		t.Space.ID, userID)
	return err
}

// EnrollCapDigest keys an org's enrollment cap in passcode_attempts. The
// prefix keeps it apart from every client-address key.
func EnrollCapDigest(orgID string) []byte {
	sum := sha256.Sum256([]byte("enroll|" + orgID))
	return sum[:]
}

// InviteCheck reads, without locking or spending anything, whether a handle
// is live for the target space and whether it enrolls, and whether the
// person holds a revoked row in the target org. It backs the enroll preview;
// Enroll re-reads all of it under lock.
func (s *Spaces) InviteCheck(ctx context.Context, t EnrollTarget, userID string, handleHash []byte) (handleLive, handleEnrolls, revoked bool, err error) {
	var enrolls *bool
	err = s.Pool.QueryRow(ctx, `
		select (select enrolls from space_invite_handles
		        where token_hash = $1 and space_id = $2 and expires_at > now()),
		       exists (select 1 from org_members
		               where org_id = $3 and user_id = $4 and revoked_at is not null)`,
		handleHash, t.Space.ID, t.Org.ID, userID).Scan(&enrolls, &revoked)
	if err != nil {
		return false, false, false, err
	}
	return enrolls != nil, enrolls != nil && *enrolls, revoked, nil
}
