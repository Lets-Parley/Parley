package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// ErrNoInvite means no org's live invite carries that token.
var ErrNoInvite = errors.New("no such org invite")

// OrgInvite is what a live invite token resolves to for one caller.
type OrgInvite struct {
	Org Org
	// Enrolls is whether the org takes invites: self-service, or switched on.
	Enrolls bool
	// Member and Revoked describe the caller's own org_members row.
	Member, Revoked bool
}

// CheckInvite reads what a token would do for a person, writing nothing. It
// backs the redeem preview; RedeemInvite re-reads all of it under lock.
func (o *Orgs) CheckInvite(ctx context.Context, tokenHash []byte, userID string) (OrgInvite, error) {
	var inv OrgInvite
	err := o.Pool.QueryRow(ctx, `
		select o.id, o.slug, o.name, (o.claim_value is null and o.slug <> 'default') or o.invites_enroll,
		       m.user_id is not null and m.revoked_at is null, m.revoked_at is not null
		from org_invites i
		join orgs o on o.id = i.org_id
		left join org_members m on m.org_id = o.id and m.user_id = $2
		where i.token_hash = $1`, tokenHash, userID,
	).Scan(&inv.Org.ID, &inv.Org.Slug, &inv.Org.Name, &inv.Enrolls, &inv.Member, &inv.Revoked)
	if errors.Is(err, pgx.ErrNoRows) {
		return OrgInvite{}, ErrNoInvite
	}
	if err != nil {
		return OrgInvite{}, fmt.Errorf("reading an org invite: %w", err)
	}
	return inv, nil
}

// RedeemInvite makes a person a member of the org whose live invite carries
// the token, under the same rules and the same hourly cap as Spaces.Enroll.
//
// Lock order: orgs (for no key update), then org_invites, then org_members. The org
// comes first because a purge locks it and cascades to the other two, and the
// member insert needs a key share on it. The org lock also holds the
// invites_enroll switch still, and is not a share: new sharers would overtake a
// waiting revoke. The invite row is locked for the whole
// transaction, so a rotate or revoke either lands first, and the token is
// gone, or waits until this enrollment has committed.
func (o *Orgs) RedeemInvite(ctx context.Context, tokenHash []byte, userID string, capLimit int, capWindow time.Duration) (Org, EnrollOutcome, error) {
	var org Org
	out := EnrollBadHandle
	err := pgx.BeginFunc(ctx, o.Pool, func(tx pgx.Tx) error {
		var enrolls bool
		err := tx.QueryRow(ctx, `
			select id, slug, name, (claim_value is null and slug <> 'default') or invites_enroll
			from orgs where id = (select org_id from org_invites where token_hash = $1)
			for no key update`, tokenHash).Scan(&org.ID, &org.Slug, &org.Name, &enrolls)
		if err == nil {
			err = tx.QueryRow(ctx,
				"select 1 from org_invites where org_id = $1 and token_hash = $2 for update",
				org.ID, tokenHash).Scan(new(int))
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return errRollback
		}
		if err != nil {
			return fmt.Errorf("locking an org invite: %w", err)
		}
		member, revoked, err := lockOrgMember(ctx, tx, org.ID, userID)
		if err != nil {
			return err
		}
		if member && !revoked {
			out = EnrollAlreadyMember
			return nil
		}
		if revoked || !enrolls {
			out = EnrollRefused
			return nil
		}
		if out, err = enrollOrgMember(ctx, tx, org.ID, userID, capLimit, capWindow); err != nil || out == EnrollAlreadyMember {
			return err
		}
		if _, err := tx.Exec(ctx, `
			insert into org_audit_log (org_id, org_slug, space_slug, actor_id, action, detail)
			values ($1, $2, '', $3, 'member.enroll', 'via org invite')`,
			org.ID, org.Slug, userID); err != nil {
			return fmt.Errorf("writing the enrollment audit: %w", err)
		}
		return nil
	})
	if err != nil && !errors.Is(err, errRollback) {
		return Org{}, EnrollRefused, err
	}
	return org, out, nil
}
