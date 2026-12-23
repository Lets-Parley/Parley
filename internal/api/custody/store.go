package custody

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/principal"
	"github.com/lets-parley/parley/internal/recovery"
)

var (
	ErrNoSpace = errors.New("no such space")
	// ErrNotAMember covers both "not a member of this space" and "not a member
	// of this org": every caller of it already knows which question it asked.
	ErrNotAMember = errors.New("not a member")
	// ErrNotAbandoned refuses a claim on a space somebody is still in.
	ErrNotAbandoned = errors.New("this space still has members")
	// ErrLastAdmin is the org-level counterpart of store.ErrLastOwner.
	ErrLastAdmin = errors.New("the last org admin cannot be demoted or revoked")
	// ErrWouldStrandSpace reports that a revoke would leave at least one space
	// with no owner. The blocking slugs come back alongside it.
	ErrWouldStrandSpace     = errors.New("this would leave a space with no owner")
	ErrConfirmationRequired = errors.New("the org's slug is required to confirm")
	// ErrNotAdmin and ErrNotInOrg are LockAdmin's two refusals: the actor is an
	// ordinary member of the org, or is not in it.
	ErrNotAdmin = errors.New("not an org admin")
	ErrNotInOrg = errors.New("not in this org")
)

// Store is custody's own view of the database. It deliberately does not reuse
// internal/store: linking that package in would put every session, presence
// and vote query one identifier away from a custody handler, which is exactly
// the boundary this phase exists to draw.
type Store struct {
	Pool *pgxpool.Pool

	// NewPasscode draws a fresh join code. A revoke rotates the code of every
	// protected space the person was in (#1395), so the codes they read while
	// a member stop enrolling a second account. It lives in the api package
	// with the alphabet; this package does not import it.
	NewPasscode func() string

	// NewInviteToken draws an org invite's token and the hash to keep. It is
	// store.NewToken, passed in because this package does not import store.
	NewInviteToken func() (plain string, hash []byte)

	// hooks are interruption points inside a purge, nil everywhere but this
	// package's own tests. A purge is one transaction with no seam an ordinary
	// input can reach into, and the states worth pinning — another session
	// committing a space mid-purge, the destructive half failing part-way —
	// exist only between its statements.
	hooks purgeHooks
}

// purgeHooks is test-only and unexported: nothing outside this package can
// name it, set it, or observe that it exists.
type purgeHooks struct {
	// afterCount runs after the preview count and before anything is
	// destroyed: the window in which another session's write used to go
	// unreported.
	afterCount func(context.Context) error
	// beforeOrgDelete runs after the spaces and the audit record, immediately
	// before the org row itself goes.
	beforeOrgDelete func(context.Context, pgx.Tx) error
}

// SpacesInOrg lists every space in the org, private and archived ones
// included, as metadata only.
func (s *Store) SpacesInOrg(ctx context.Context, orgID string) ([]CustodySpace, error) {
	rows, err := s.Pool.Query(ctx, `
		select sp.id, sp.slug, sp.name, sp.visibility, sp.archived_at, sp.passcode <> '',
		       count(m.user_id),
		       coalesce(array_agg(m.user_id::text) filter (where m.role = 'owner'), '{}')
		from spaces sp
		left join members m on m.space_id = sp.id
		where sp.org_id = $1
		group by sp.id
		order by sp.name`, orgID)
	if err != nil {
		return nil, fmt.Errorf("listing the org's spaces: %w", err)
	}
	defer rows.Close()
	spaces := []CustodySpace{}
	for rows.Next() {
		var sp CustodySpace
		if err := rows.Scan(&sp.ID, &sp.Slug, &sp.Name, &sp.Visibility, &sp.ArchivedAt, &sp.Protected, &sp.MemberCount, &sp.OwnerIDs); err != nil {
			return nil, fmt.Errorf("listing the org's spaces: %w", err)
		}
		spaces = append(spaces, sp)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("listing the org's spaces: %w", err)
	}
	return spaces, nil
}

// SpaceRef is the little a custody action needs to know about a space: enough
// to act on it and to name it in the audit log, and nothing else.
type SpaceRef struct {
	ID         string
	Slug       string
	Visibility string
}

// SpaceBySlug resolves a slug inside the org the caller is scoped to. The org
// id is part of the WHERE rather than checked afterwards, so a slug that
// exists in another org is simply not found.
func (s *Store) SpaceBySlug(ctx context.Context, orgID, slug string) (SpaceRef, error) {
	var sp SpaceRef
	err := s.Pool.QueryRow(ctx,
		"select id, slug, visibility from spaces where org_id = $1 and slug = $2", orgID, slug).
		Scan(&sp.ID, &sp.Slug, &sp.Visibility)
	if errors.Is(err, pgx.ErrNoRows) {
		return SpaceRef{}, ErrNoSpace
	}
	if err != nil {
		return SpaceRef{}, fmt.Errorf("reading a space: %w", err)
	}
	return sp, nil
}

// LockAdmin reads the acting admin's role in the same transaction as the write
// it precedes, and holds it until commit. Every admin write here calls it, and
// so do the plugin and catalog writes in internal/api.
//
// It locks the org row and then the actor's org_members row, so call it after
// any spaces or invite handles and before any other org_members, members or
// plugin_installs row (see the lock-order comment on
// store.Spaces.SetPasscodeAsOwner). The org row puts an org's admin writes in
// one queue, so two of them never take
// org_members rows in opposite orders. Neither lock is a share: new sharers
// overtake a waiting exclusive lock. No key update still lets foreign-key
// checks on the org through.
func LockAdmin(ctx context.Context, tx pgx.Tx, scope Scope) error {
	if _, err := tx.Exec(ctx, "select 1 from orgs where id = $1 for no key update", scope.OrgID); err != nil {
		return fmt.Errorf("locking the org: %w", err)
	}
	var role string
	var revoked bool
	err := tx.QueryRow(ctx,
		"select role, revoked_at is not null from org_members where org_id = $1 and user_id = $2 for no key update",
		scope.OrgID, scope.ActorID).Scan(&role, &revoked)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && revoked) {
		return ErrNotInOrg
	}
	if err != nil {
		return fmt.Errorf("locking the actor's membership: %w", err)
	}
	if role != orgRoleAdmin {
		return ErrNotAdmin
	}
	return nil
}

// lockSpaceAsAdmin locks one of the org's spaces, then calls LockAdmin. The
// actor is refused before a missing space is reported.
func lockSpaceAsAdmin(ctx context.Context, tx pgx.Tx, scope Scope, sp SpaceRef) error {
	tag, err := tx.Exec(ctx, "select 1 from spaces where id = $1 and org_id = $2 for update", sp.ID, scope.OrgID)
	if err != nil {
		return fmt.Errorf("locking a space: %w", err)
	}
	if err := LockAdmin(ctx, tx, scope); err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNoSpace
	}
	return nil
}

// SpaceChange is a partial update: a nil field is left alone.
type SpaceChange struct {
	Name       *string
	Visibility *string
	Archived   *bool
}

// UpdateSpace applies a partial change and records each part of it in the
// same transaction. The org id rides along in the WHERE so a stale space id
// from another org cannot be written through this path.
func (s *Store) UpdateSpace(ctx context.Context, scope Scope, sp SpaceRef, c SpaceChange) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockSpaceAsAdmin(ctx, tx, scope, sp); err != nil {
			return err
		}
		var oldName, oldVisibility string
		var oldArchivedAt *time.Time
		if err := tx.QueryRow(ctx, "select name, visibility, archived_at from spaces where id = $1", sp.ID).
			Scan(&oldName, &oldVisibility, &oldArchivedAt); err != nil {
			return fmt.Errorf("reading a space: %w", err)
		}
		// Only a value that actually changes is written or recorded: a no-op
		// would otherwise fill the log, and re-archiving would move archived_at.
		if c.Name != nil && *c.Name == oldName {
			c.Name = nil
		}
		if c.Visibility != nil && *c.Visibility == oldVisibility {
			c.Visibility = nil
		}
		if c.Archived != nil && *c.Archived == (oldArchivedAt != nil) {
			c.Archived = nil
		}
		if c.Name == nil && c.Visibility == nil && c.Archived == nil {
			return nil
		}
		var archivedAt *time.Time
		if c.Archived != nil && *c.Archived {
			now := time.Now().UTC()
			archivedAt = &now
		}
		if _, err := tx.Exec(ctx, `
			update spaces set
				name = coalesce($3, name),
				visibility = coalesce($4, visibility),
				archived_at = case when $5::bool then $6 else archived_at end
			where id = $1 and org_id = $2`,
			sp.ID, scope.OrgID, c.Name, c.Visibility, c.Archived != nil, archivedAt); err != nil {
			return fmt.Errorf("updating a space: %w", err)
		}
		if c.Name != nil {
			if err := audit(ctx, tx, scope, sp, "space.rename", oldName+" to "+*c.Name); err != nil {
				return err
			}
		}
		if c.Visibility != nil {
			if err := audit(ctx, tx, scope, sp, "space.visibility", *c.Visibility); err != nil {
				return err
			}
		}
		if c.Archived != nil {
			action := "space.unarchive"
			if *c.Archived {
				action = "space.archive"
			}
			return audit(ctx, tx, scope, sp, action, "")
		}
		return nil
	})
}

// DeleteSpace removes a space and everything under it — sessions, stories,
// standup rows, presence and memberships all cascade — and records that it
// happened. The audit row is written first and in the same transaction, so a
// deletion can never land without one.
func (s *Store) DeleteSpace(ctx context.Context, scope Scope, sp SpaceRef) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockSpaceAsAdmin(ctx, tx, scope, sp); err != nil {
			return err
		}
		if err := audit(ctx, tx, scope, sp, "space.delete", ""); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "delete from spaces where id = $1 and org_id = $2", sp.ID, scope.OrgID); err != nil {
			return fmt.Errorf("deleting a space: %w", err)
		}
		return nil
	})
}

// AddOwner promotes an existing member of the space. It is additive: the row
// lock is taken over the space's whole membership so the "is this person
// actually a member" answer cannot go stale between the check and the write,
// and no other member's role is touched.
func (s *Store) AddOwner(ctx context.Context, scope Scope, sp SpaceRef, userID string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockSpaceAsAdmin(ctx, tx, scope, sp); err != nil {
			return err
		}
		var role string
		err := tx.QueryRow(ctx,
			"select role from members where space_id = $1 and user_id = $2 for update", sp.ID, userID).Scan(&role)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotAMember
		}
		if err != nil {
			return fmt.Errorf("reading space membership: %w", err)
		}
		if role == roleOwner {
			return nil
		}
		if _, err := tx.Exec(ctx,
			"update members set role = $3 where space_id = $1 and user_id = $2", sp.ID, userID, roleOwner); err != nil {
			return fmt.Errorf("granting space ownership: %w", err)
		}
		return audit(ctx, tx, scope, sp, "space.add_owner", "granted ownership to "+userID)
	})
}

// ClaimSpace makes the acting admin the owner of a space nobody is left in.
//
// The space row is locked first so the emptiness check cannot be raced by a
// join: an empty membership set has no rows to lock, so locking `members`
// would guard nothing.
func (s *Store) ClaimSpace(ctx context.Context, scope Scope, sp SpaceRef) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockSpaceAsAdmin(ctx, tx, scope, sp); err != nil {
			return err
		}
		var remaining int
		if err := tx.QueryRow(ctx, "select count(*) from members where space_id = $1", sp.ID).Scan(&remaining); err != nil {
			return fmt.Errorf("counting space members: %w", err)
		}
		if remaining > 0 {
			return ErrNotAbandoned
		}
		if _, err := tx.Exec(ctx,
			"insert into members (space_id, user_id, role) values ($1, $2, $3)", sp.ID, scope.ActorID, roleOwner); err != nil {
			return fmt.Errorf("claiming a space: %w", err)
		}
		return audit(ctx, tx, scope, sp, "space.claim", "claimed an abandoned space")
	})
}

// OrgMembers lists the org's membership, revoked rows included: an admin
// cannot un-revoke somebody they cannot see.
func (s *Store) OrgMembers(ctx context.Context, orgID string) ([]OrgMember, error) {
	rows, err := s.Pool.Query(ctx, `
		select m.user_id, u.name, m.role, m.revoked_at, m.enrolled_via,
		       count(sp.id), max(sm.last_seen_at) filter (where sp.id is not null)
		from org_members m join users u on u.id = m.user_id
		left join members sm on sm.user_id = m.user_id
		left join spaces sp on sp.id = sm.space_id and sp.org_id = m.org_id
		where m.org_id = $1
		group by m.user_id, u.name, m.role, m.revoked_at, m.enrolled_via
		order by u.name`, orgID)
	if err != nil {
		return nil, fmt.Errorf("listing org members: %w", err)
	}
	defer rows.Close()
	members := []OrgMember{}
	for rows.Next() {
		var m OrgMember
		if err := rows.Scan(&m.UserID, &m.Name, &m.Role, &m.RevokedAt, &m.EnrolledVia, &m.SpaceCount, &m.LastSeenAt); err != nil {
			return nil, fmt.Errorf("listing org members: %w", err)
		}
		members = append(members, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("listing org members: %w", err)
	}
	return members, nil
}

// AuditLog reads one page of the org's audit log, newest first. It filters by
// org_id, so records orphaned by a purge (org_id nulled) belong to nobody's
// log. The actor's name comes through org_members, the same lookup OrgMembers
// uses, so a name is only ever shown for somebody who was in this org.
//
// plugin.action rows written before the writer dropped the session id carry
// "/api/sessions/<id>" in their detail; it is cut out here, so an admin never
// reads a session id (gotcha 26).
func (s *Store) AuditLog(ctx context.Context, orgID string, cursor *AuditCursor, limit int) ([]AuditEntry, error) {
	var at *time.Time
	var id *string
	if cursor != nil {
		at, id = &cursor.At, &cursor.ID
	}
	rows, err := s.Pool.Query(ctx, `
		select a.id, a.created_at, u.name, a.action, a.space_slug,
			case when a.action = 'plugin.action'
				then regexp_replace(a.detail, '/api/sessions/[^/ ]*', '', 'g')
				else a.detail end
		from org_audit_log a
		left join org_members m on m.org_id = a.org_id and m.user_id = a.actor_id
		left join users u on u.id = m.user_id
		where a.org_id = $1 and ($2::timestamptz is null or (a.created_at, a.id) < ($2, $3::uuid))
		order by a.created_at desc, a.id desc
		limit $4`, orgID, at, id, limit)
	if err != nil {
		return nil, fmt.Errorf("reading the audit log: %w", err)
	}
	defer rows.Close()
	entries := []AuditEntry{}
	for rows.Next() {
		var e AuditEntry
		if err := rows.Scan(&e.ID, &e.CreatedAt, &e.ActorName, &e.Action, &e.SpaceSlug, &e.Detail); err != nil {
			return nil, fmt.Errorf("reading the audit log: %w", err)
		}
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading the audit log: %w", err)
	}
	return entries, nil
}

// SetOrgRole promotes or demotes an org member, refusing to demote the last
// admin. The precedent is store.ErrLastOwner: an org nobody can administer can
// never be recovered, and that is true whether the demotion is aimed at
// somebody else or at oneself.
func (s *Store) SetOrgRole(ctx context.Context, scope Scope, userID, role string) error {
	orgID := scope.OrgID
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return err
		}
		current, admins, err := lockOrgMembership(ctx, tx, orgID, userID)
		if err != nil {
			return err
		}
		if current == orgRoleAdmin && role != orgRoleAdmin && admins < 2 {
			return ErrLastAdmin
		}
		if current == role {
			return nil
		}
		if _, err := tx.Exec(ctx,
			"update org_members set role = $3 where org_id = $1 and user_id = $2", orgID, userID, role); err != nil {
			return fmt.Errorf("setting an org role: %w", err)
		}
		return audit(ctx, tx, scope, SpaceRef{}, "member.role", userID+" to "+role)
	})
}

// lockOrgMembership reads the target's live role and the org's live admin
// count from one locked snapshot, so two admins demoting each other at the
// same instant cannot both see the other and both succeed. It is the same
// shape as store.Spaces.mutateMembership, one level up.
func lockOrgMembership(ctx context.Context, tx pgx.Tx, orgID, userID string) (string, int, error) {
	rows, err := tx.Query(ctx,
		"select user_id, role from org_members where org_id = $1 and revoked_at is null order by user_id for update", orgID)
	if err != nil {
		return "", 0, fmt.Errorf("locking org membership: %w", err)
	}
	var current string
	found := false
	admins := 0
	for rows.Next() {
		var id, role string
		if err := rows.Scan(&id, &role); err != nil {
			rows.Close()
			return "", 0, fmt.Errorf("reading org membership: %w", err)
		}
		if role == orgRoleAdmin {
			admins++
		}
		if id == userID {
			current, found = role, true
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return "", 0, fmt.Errorf("reading org membership: %w", err)
	}
	if !found {
		return "", admins, ErrNotAMember
	}
	return current, admins, nil
}

// RevokeOrgMember removes somebody from the org and from every space in it, in
// one transaction, and reports the spaces it removed them from as well as the
// spaces that block it.
//
// The removed ids are what the caller aims a disconnect at. They are the scope
// of the revoke and nothing wider: this person may hold spaces in other orgs,
// which this transaction does not touch and whose sockets must survive.
//
// Per space it does exactly what mutateMembership would have done one call at
// a time: if the person is the sole owner it promotes a replacement, and if
// there is nobody to promote it refuses and nothing at all is written. The
// promotion rule is the one 0015_member_roles.sql already established for this
// problem — most recent last_seen_at, user_id as the tiebreak — and it
// excludes the person being revoked.
func (s *Store) RevokeOrgMember(ctx context.Context, scope Scope, userID string) (removed, blocked []string, err error) {
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		removed, blocked = nil, nil
		var alreadyRevoked bool
		if err := tx.QueryRow(ctx,
			"select exists (select 1 from org_members where org_id = $1 and user_id = $2 and revoked_at is not null)",
			scope.OrgID, userID).Scan(&alreadyRevoked); err != nil {
			return fmt.Errorf("reading a revocation: %w", err)
		}
		if alreadyRevoked {
			return LockAdmin(ctx, tx, scope)
		}
		// The person's spaces are locked first, in the order SetPasscodeAsOwner
		// takes its locks (spaces, then org_members, then members), because
		// the revoke below rotates their join codes.
		if _, err := tx.Exec(ctx, `
			select 1 from spaces sp
			where sp.org_id = $1 and exists (select 1 from members m where m.space_id = sp.id and m.user_id = $2)
			order by sp.id
			for no key update`, scope.OrgID, userID); err != nil {
			return fmt.Errorf("locking the member's spaces: %w", err)
		}
		// Their handles go now, before org_members is locked: Spaces.Enroll
		// locks a handle and then an org_members row, so taking them in the
		// other order here would deadlock against it.
		if _, err := tx.Exec(ctx, `
			delete from space_invite_handles h using spaces sp
			where h.space_id = sp.id and sp.org_id = $1
			  and exists (select 1 from members m where m.space_id = sp.id and m.user_id = $2)`,
			scope.OrgID, userID); err != nil {
			return fmt.Errorf("dropping invite handles: %w", err)
		}
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return err
		}
		// The org's invite link goes too, for the reason the join codes rotate
		// below: they may hold the link and own a second account.
		hadInvite, err := dropInvite(ctx, tx, scope.OrgID)
		if err != nil {
			return err
		}
		current, admins, err := lockOrgMembership(ctx, tx, scope.OrgID, userID)
		// Somebody with no membership row is still revocable: the tombstone is
		// an upsert precisely so an admin can shut the door before the person
		// has ever been through it.
		if err != nil && !errors.Is(err, ErrNotAMember) {
			return err
		}
		if errors.Is(err, ErrNotAMember) {
			// A self-service org (no claim value, not the default org) has no
			// claim anyone could join by, so a tombstone there protects
			// nothing; it would only let its admin reach an outsider. Whether
			// the account exists is not disclosed.
			var selfService bool
			if err := tx.QueryRow(ctx,
				"select claim_value is null and slug <> 'default' from orgs where id = $1",
				scope.OrgID).Scan(&selfService); err != nil {
				return fmt.Errorf("reading the org's claim: %w", err)
			}
			if selfService {
				return ErrNotAMember
			}
		}
		if current == orgRoleAdmin && admins < 2 {
			return ErrLastAdmin
		}

		rows, err := tx.Query(ctx, `
			select sp.id, sp.slug, m.role,
			       (select count(*) from members o where o.space_id = sp.id and o.role = 'owner')
			from members m join spaces sp on sp.id = m.space_id
			where sp.org_id = $1 and m.user_id = $2
			order by sp.slug
			for update of m`, scope.OrgID, userID)
		if err != nil {
			return fmt.Errorf("reading the member's spaces: %w", err)
		}
		type spaceRow struct {
			id, slug, role string
			owners         int
		}
		var spaces []spaceRow
		for rows.Next() {
			var sr spaceRow
			if err := rows.Scan(&sr.id, &sr.slug, &sr.role, &sr.owners); err != nil {
				rows.Close()
				return fmt.Errorf("reading the member's spaces: %w", err)
			}
			spaces = append(spaces, sr)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return fmt.Errorf("reading the member's spaces: %w", err)
		}

		var needPromotion []string
		needsOne := map[string]bool{}
		for _, sr := range spaces {
			// A space that already has a second owner needs no promotion at
			// all: the grant is additive, so promoting anyway would quietly
			// hand ownership to somebody nobody chose.
			if sr.role != roleOwner || sr.owners > 1 {
				continue
			}
			needPromotion = append(needPromotion, sr.id)
			needsOne[sr.id] = true
		}
		promoted, err := promoteSuccessors(ctx, tx, needPromotion, userID)
		if err != nil {
			return err
		}
		// A space that needed a successor and did not get one has nobody left
		// to promote, and blocks the whole revoke. `spaces` is ordered by slug,
		// so the refusal names them in a stable order.
		for _, sr := range spaces {
			if needsOne[sr.id] && !promoted[sr.id] {
				blocked = append(blocked, sr.slug)
			}
		}
		if len(blocked) > 0 {
			return ErrWouldStrandSpace
		}
		for _, sr := range spaces {
			removed = append(removed, sr.id)
		}

		if _, err := tx.Exec(ctx, `
			delete from members m using spaces sp
			where sp.id = m.space_id and sp.org_id = $1 and m.user_id = $2`, scope.OrgID, userID); err != nil {
			return fmt.Errorf("removing the member's spaces: %w", err)
		}
		// Every code the person could read is now a way back in, for them on
		// a second account or for anyone they handed it to, and an invite can
		// enroll. So each protected space they were in gets a new code and
		// loses its outstanding handles, in this transaction. An open space
		// has no code to rotate and its handles never enroll.
		// One statement whatever the space count, like the rest of the revoke.
		if len(spaces) > 0 {
			if s.NewPasscode == nil {
				return errors.New("custody store has no passcode source")
			}
			ids := make([]string, len(spaces))
			codes := make([]string, len(spaces))
			for i, sr := range spaces {
				ids[i], codes[i] = sr.id, s.NewPasscode()
			}
			var actor *string
			if scope.ActorID != "" {
				actor = &scope.ActorID
			}
			if _, err := tx.Exec(ctx, `
				with r as (
					update spaces sp set passcode = v.code
					from unnest($1::uuid[], $2::text[]) as v(id, code)
					where sp.id = v.id and sp.passcode <> ''
					returning sp.id, sp.slug
				)
				insert into org_audit_log (org_id, org_slug, space_id, space_slug, actor_id, action, detail)
				select $3, $4, r.id, r.slug, $5, 'space.passcode.rotate', 'member revoked' from r`,
				ids, codes, scope.OrgID, scope.OrgSlug, actor); err != nil {
				return fmt.Errorf("rotating join codes: %w", err)
			}
		}
		// Same reason a space-level RemoveMember prunes these: the person can
		// never cast again, and open-voting completion trusts round_voters
		// without re-deriving membership on every vote. Leaving them in
		// session_participants would also resurrect them on the next snapshot.
		if _, err := tx.Exec(ctx, `
			delete from round_voters rv
			using stories st
			join sessions s on s.id = st.session_id
			join spaces sp on sp.id = s.space_id
			where rv.story_id = st.id and rv.user_id = $1 and sp.org_id = $2`,
			userID, scope.OrgID); err != nil {
			return fmt.Errorf("dropping the member from open rounds: %w", err)
		}
		if _, err := tx.Exec(ctx, `
			delete from session_participants sp
			using sessions s
			join spaces spc on spc.id = s.space_id
			where sp.session_id = s.id and sp.user_id = $1 and spc.org_id = $2`,
			userID, scope.OrgID); err != nil {
			return fmt.Errorf("dropping the member from session rosters: %w", err)
		}
		// An upsert rather than an update: an admin may revoke somebody with
		// no org_members row yet, where an update would affect zero rows and
		// the next sign-in would insert a clean one.
		if _, err := tx.Exec(ctx, `
			insert into org_members (org_id, user_id, role, revoked_at)
			values ($1, $2, $3, now())
			on conflict (org_id, user_id) do update set revoked_at = now()`,
			scope.OrgID, userID, orgRoleMember); err != nil {
			return fmt.Errorf("revoking an org member: %w", err)
		}
		// The calendar feed is a long-lived credential. Revoking the org
		// membership revokes it in the same transaction, so a URL handed out
		// earlier stops resolving even for spaces in other orgs — the person
		// mints a new one, and that one sees only what they still belong to.
		// The statement is duplicated here on purpose: this package does not
		// import internal/store.
		if _, err := tx.Exec(ctx,
			"update ics_feed_tokens set revoked_at = now() where user_id = $1 and revoked_at is null",
			userID); err != nil {
			return fmt.Errorf("revoking the calendar feed: %w", err)
		}
		// The Jira connection is this org's only, so it goes with the
		// membership; a later restore starts without one.
		if _, err := tx.Exec(ctx,
			"delete from jira_user_connections where org_id = $1 and user_id = $2",
			scope.OrgID, userID); err != nil {
			return fmt.Errorf("revoking the jira connection: %w", err)
		}
		// Recorded only now: audit also writes the security log, and every
		// refusal above rolls the delete back.
		if hadInvite {
			if err := audit(ctx, tx, scope, SpaceRef{}, "org.invite.revoke", "member revoked"); err != nil {
				return err
			}
		}
		return audit(ctx, tx, scope, SpaceRef{}, "member.revoke", userID)
	})
	if err != nil {
		return nil, blocked, err
	}
	return removed, nil, nil
}

// promoteSuccessors gives every named space a new owner in one statement and
// reports which ones got one. A space missing from the result had no eligible
// member left, which is the caller's cue to refuse.
//
// The per-space rule is unchanged, only evaluated set-wise: `distinct on
// (space_id)` picks one candidate per space, and the ORDER BY carries 0015's
// rule — most recent last_seen_at, user_id as the tiebreak — with space_id
// leading it because `distinct on` requires that. The person being revoked is
// excluded, and the update touches only the rows the candidate set names, so
// a space that already has a second owner is never reached: it is not in the
// list at all.
func promoteSuccessors(ctx context.Context, tx pgx.Tx, spaceIDs []string, userID string) (map[string]bool, error) {
	promoted := map[string]bool{}
	if len(spaceIDs) == 0 {
		return promoted, nil
	}
	rows, err := tx.Query(ctx, `
		with candidates as (
			select distinct on (m.space_id) m.space_id, m.user_id
			from members m
			where m.space_id = any($1::uuid[]) and m.user_id <> $2
			order by m.space_id, m.last_seen_at desc, m.user_id
		)
		update members m set role = $3
		from candidates c
		where m.space_id = c.space_id and m.user_id = c.user_id
		returning m.space_id::text`, spaceIDs, userID, roleOwner)
	if err != nil {
		return nil, fmt.Errorf("promoting successor owners: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var spaceID string
		if err := rows.Scan(&spaceID); err != nil {
			return nil, fmt.Errorf("promoting successor owners: %w", err)
		}
		promoted[spaceID] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("promoting successor owners: %w", err)
	}
	return promoted, nil
}

// RestoreOrgMember lifts a revocation. Only a revoked row is restorable: an
// active membership is not something to "restore", and reporting it as missing
// keeps the two states honestly apart.
func (s *Store) RestoreOrgMember(ctx context.Context, scope Scope, userID string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx,
			"update org_members set revoked_at = null where org_id = $1 and user_id = $2 and revoked_at is not null",
			scope.OrgID, userID)
		if err != nil {
			return fmt.Errorf("restoring an org member: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotAMember
		}
		return audit(ctx, tx, scope, SpaceRef{}, "member.restore", userID)
	})
}

// Counts is what a purge destroys.
type Counts struct {
	Spaces   int `json:"spaces"`
	Sessions int `json:"sessions"`
}

// Purge deletes an org and everything in it, in one transaction.
//
// A purge reports what it destroyed, not what it expected to destroy: the
// numbers come back from the delete itself, so a space committed by somebody
// else while the purge was running is counted rather than quietly vaporized.
// The counts read before the confirmation is checked are a preview and are
// reported only on the refusal path, where nothing has been destroyed at all.
//
// An interrupted purge is a rolled-back transaction and leaves the org and
// every space exactly as they were — which matters more here than anywhere
// else in the codebase, because spaces.org_id is `on delete restrict`: a
// half-finished purge would otherwise leave some spaces gone, the rest
// standing, and the org row undeletable, with no described way back.
func (s *Store) Purge(ctx context.Context, scope Scope, confirm string) (Counts, error) {
	var counts Counts
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return counts, fmt.Errorf("beginning an org purge: %w", err)
	}
	defer tx.Rollback(ctx)

	counts, err = countOrgContents(ctx, tx, scope.OrgID)
	if err != nil {
		return counts, err
	}
	if confirm != scope.OrgSlug {
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return Counts{}, err
		}
		return counts, ErrConfirmationRequired
	}
	if s.hooks.afterCount != nil {
		if err := s.hooks.afterCount(ctx); err != nil {
			return counts, err
		}
	}
	counts, err = purgeTx(ctx, tx, scope, s.hooks.beforeOrgDelete)
	if err != nil {
		return counts, err
	}
	if err := tx.Commit(ctx); err != nil {
		return counts, fmt.Errorf("committing an org purge: %w", err)
	}
	return counts, nil
}

// countOrgContents is the preview a refused purge reports. It is deliberately
// not the number a completed purge reports: under read committed another
// session can commit a space between this select and the delete, and that
// space would be destroyed without ever appearing here.
func countOrgContents(ctx context.Context, tx pgx.Tx, orgID string) (Counts, error) {
	var c Counts
	if err := tx.QueryRow(ctx, `
		select (select count(*) from spaces where org_id = $1),
		       (select count(*) from sessions se join spaces sp on sp.id = se.space_id where sp.org_id = $1)`,
		orgID).Scan(&c.Spaces, &c.Sessions); err != nil {
		return c, fmt.Errorf("counting an org's contents: %w", err)
	}
	return c, nil
}

// purgeTx is the destructive half, separated so a test can run it inside a
// transaction it then aborts and prove that an interrupted purge leaves
// everything standing. It returns what it actually destroyed.
//
// The spaces and their sessions are counted by the same statement that deletes
// them, so the two cannot disagree: a single statement sees one snapshot, and
// the sessions counted are exactly the sessions the delete cascaded away.
// Counting beforehand and deleting afterwards would report a number that was
// already stale by the time the delete ran.
//
// Order is load-bearing exactly once: spaces.org_id is `on delete restrict`,
// so the spaces have to go before the org row. org_members needs no step of
// its own — it cascades with the org.
func purgeTx(ctx context.Context, tx pgx.Tx, scope Scope, beforeOrgDelete func(context.Context, pgx.Tx) error) (Counts, error) {
	var counts Counts
	if err := tx.QueryRow(ctx, `
		with doomed as (delete from spaces where org_id = $1 returning id)
		select (select count(*) from doomed),
		       (select count(*) from sessions where space_id in (select id from doomed))`,
		scope.OrgID).Scan(&counts.Spaces, &counts.Sessions); err != nil {
		return counts, fmt.Errorf("deleting the org's spaces: %w", err)
	}
	// After the spaces, which come first in the lock order. A refusal rolls
	// their delete back.
	if err := LockAdmin(ctx, tx, scope); err != nil {
		return Counts{}, err
	}
	// Written after the spaces so it can say what there actually was, still
	// inside the same transaction and still before the org row goes, and never
	// cascaded away: this is the record of the most destructive action in the
	// product, and it has to outlive everything it names.
	if err := audit(ctx, tx, scope, SpaceRef{}, "org.purge",
		fmt.Sprintf("purged %d spaces and %d sessions", counts.Spaces, counts.Sessions)); err != nil {
		return counts, err
	}
	if beforeOrgDelete != nil {
		if err := beforeOrgDelete(ctx, tx); err != nil {
			return counts, err
		}
	}
	tag, err := tx.Exec(ctx, "delete from orgs where id = $1", scope.OrgID)
	if err != nil {
		return counts, fmt.Errorf("deleting the org: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return counts, fmt.Errorf("deleting the org: it was already gone")
	}
	return counts, nil
}

// audit writes one record. The org and space slugs are stored as text
// alongside the ids because both foreign keys are `on delete set null`: a
// purge nulls the ids, and a record that could no longer say what it happened
// to would be no record at all.
func audit(ctx context.Context, tx pgx.Tx, scope Scope, sp SpaceRef, action, detail string) error {
	var spaceID, actorID *string
	if sp.ID != "" {
		spaceID = &sp.ID
	}
	// Nullable, so a record can still be written for something the system did
	// with no signed-in actor behind it. The column is `on delete set null`
	// anyway: history is not rewritten when an account goes away.
	if scope.ActorID != "" {
		actorID = &scope.ActorID
	}
	if _, err := tx.Exec(ctx, `
		insert into org_audit_log (org_id, org_slug, space_id, space_slug, actor_id, action, detail)
		values ($1, $2, $3, $4, $5, $6, $7)`,
		scope.OrgID, scope.OrgSlug, spaceID, sp.Slug, actorID, action, detail); err != nil {
		return fmt.Errorf("writing an audit record: %w", err)
	}
	subject := "open"
	if p, ok := principal.From(ctx); ok {
		subject = p.AuditSubject()
	}
	target := detail
	if target == "" {
		target = sp.Slug
	}
	slog.InfoContext(ctx, "security event",
		"event", action,
		"actor_user_id", scope.ActorID,
		"actor_subject", subject,
		"org", scope.OrgSlug,
		"space", sp.Slug,
		"target", target,
		"outcome", "ok",
		"client_addr", principal.ClientAddr(ctx),
		"request_id", middleware.GetReqID(ctx),
	)
	return nil
}

// AuditRetention reads the org's window in days; nil is forever.
func (s *Store) AuditRetention(ctx context.Context, orgID string) (*int, error) {
	var days *int
	if err := s.Pool.QueryRow(ctx, "select audit_retention_days from orgs where id = $1", orgID).Scan(&days); err != nil {
		return nil, fmt.Errorf("reading audit retention: %w", err)
	}
	return days, nil
}

// SetAuditRetention changes the window and records old and new in the same
// transaction. The record is written now and every accepted window is at
// least thirty days, so the prune that follows a shortening can never take
// the record of that shortening.
func (s *Store) SetAuditRetention(ctx context.Context, scope Scope, days *int) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return err
		}
		var old *int
		if err := tx.QueryRow(ctx, "select audit_retention_days from orgs where id = $1", scope.OrgID).Scan(&old); err != nil {
			return fmt.Errorf("reading audit retention: %w", err)
		}
		if _, err := tx.Exec(ctx, "update orgs set audit_retention_days = $2 where id = $1", scope.OrgID, days); err != nil {
			return fmt.Errorf("setting audit retention: %w", err)
		}
		return audit(ctx, tx, scope, SpaceRef{}, "audit.retention_changed", retentionLabel(old)+" to "+retentionLabel(days))
	})
}

// InviteSettings reads the org's invite switch and whether it is self-service.
func (s *Store) InviteSettings(ctx context.Context, orgID string) (InviteSettings, error) {
	var set InviteSettings
	if err := s.Pool.QueryRow(ctx,
		"select invites_enroll, claim_value is null and slug <> 'default' from orgs where id = $1", orgID,
	).Scan(&set.InvitesEnroll, &set.SelfService); err != nil {
		return set, fmt.Errorf("reading invite settings: %w", err)
	}
	return set, nil
}

// SetInvitesEnroll flips the switch and records it in the same transaction.
func (s *Store) SetInvitesEnroll(ctx context.Context, scope Scope, on bool) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "update orgs set invites_enroll = $2 where id = $1", scope.OrgID, on); err != nil {
			return fmt.Errorf("setting invites_enroll: %w", err)
		}
		detail := "off"
		if on {
			detail = "on"
		}
		return audit(ctx, tx, scope, SpaceRef{}, "org.invites_enroll", detail)
	})
}

// ErrInvitesOff means the org does not take invites, so a link could not work.
var ErrInvitesOff = errors.New("this org does not take invites")

// Invite reads the org's live invite link, or nil. The token is not kept, so
// it cannot be here. The creator's name comes through org_members, as in
// AuditLog: only somebody who was in this org is ever named.
func (s *Store) Invite(ctx context.Context, orgID string) (*InviteLink, error) {
	var l InviteLink
	err := s.Pool.QueryRow(ctx, `
		select i.created_at, u.name
		from org_invites i
		left join org_members m on m.org_id = i.org_id and m.user_id = i.created_by
		left join users u on u.id = m.user_id
		where i.org_id = $1`, orgID).Scan(&l.CreatedAt, &l.CreatedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading the org invite: %w", err)
	}
	return &l, nil
}

// CreateInvite makes the org's invite link, replacing any there was, and
// returns its token: the only time it is readable.
func (s *Store) CreateInvite(ctx context.Context, scope Scope) (string, time.Time, error) {
	plain, hash := s.NewInviteToken()
	var createdAt time.Time
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return err
		}
		var enrolls bool
		if err := tx.QueryRow(ctx,
			"select (claim_value is null and slug <> 'default') or invites_enroll from orgs where id = $1",
			scope.OrgID).Scan(&enrolls); err != nil {
			return fmt.Errorf("reading invite settings: %w", err)
		}
		if !enrolls {
			return ErrInvitesOff
		}
		// xmax is zero on a fresh insert and set when the upsert replaced a row.
		var rotated bool
		if err := tx.QueryRow(ctx, `
			insert into org_invites (org_id, token_hash, created_by) values ($1, $2, $3)
			on conflict (org_id) do update
			set token_hash = excluded.token_hash, created_by = excluded.created_by, created_at = now()
			returning xmax <> 0, created_at`, scope.OrgID, hash, scope.ActorID).Scan(&rotated, &createdAt); err != nil {
			return fmt.Errorf("creating the org invite: %w", err)
		}
		action := "org.invite.create"
		if rotated {
			action = "org.invite.rotate"
		}
		return audit(ctx, tx, scope, SpaceRef{}, action, "")
	})
	if err != nil {
		return "", time.Time{}, err
	}
	return plain, createdAt, nil
}

// RevokeInvite deletes the org's invite link. With none there it does nothing.
func (s *Store) RevokeInvite(ctx context.Context, scope Scope) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := LockAdmin(ctx, tx, scope); err != nil {
			return err
		}
		dropped, err := dropInvite(ctx, tx, scope.OrgID)
		if err != nil || !dropped {
			return err
		}
		return audit(ctx, tx, scope, SpaceRef{}, "org.invite.revoke", "")
	})
}

// dropInvite deletes the org's invite and reports whether there was one. Call
// LockAdmin first: a link still being made has no row here to delete or wait
// on, only the org lock.
func dropInvite(ctx context.Context, tx pgx.Tx, orgID string) (bool, error) {
	tag, err := tx.Exec(ctx, "delete from org_invites where org_id = $1", orgID)
	if err != nil {
		return false, fmt.Errorf("deleting the org invite: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

func retentionLabel(days *int) string {
	if days == nil {
		return "forever"
	}
	return fmt.Sprintf("%d days", *days)
}

// auditPruneLockID is the prune's own advisory lock (AGENTS.md gotcha 3):
// never migrationLockID or the plugin pin's. It is a try-lock per batch, so a
// replica that finds another pruning skips the tick rather than waiting.
const auditPruneLockID int64 = 0x7061726c657961

const auditPruneBatch = 1000

// PrunedOrg is how many records one pass deleted for one org.
type PrunedOrg struct {
	OrgID, OrgSlug string
	Deleted        int64
}

// PruneAudit deletes, in batches, the records of orgs with a window that are
// older than it. The join on orgs is the org filter: a record whose org_id is
// null (its org was purged, gotcha 28) matches no org and is never pruned.
func (s *Store) PruneAudit(ctx context.Context) ([]PrunedOrg, error) {
	byOrg := map[string]*PrunedOrg{}
	var order []string
	for {
		var n int64
		err := s.inTx(ctx, func(tx pgx.Tx) error {
			var got bool
			if err := tx.QueryRow(ctx, "select pg_try_advisory_xact_lock($1)", auditPruneLockID).Scan(&got); err != nil {
				return fmt.Errorf("taking the audit prune lock: %w", err)
			}
			if !got {
				return nil
			}
			rows, err := tx.Query(ctx, `
				delete from org_audit_log
				where id = any (array(
					select a.id from org_audit_log a
					join orgs o on o.id = a.org_id
					where o.audit_retention_days is not null
					  and a.created_at < now() - make_interval(days => o.audit_retention_days)
					limit $1))
				returning org_id::text, org_slug`, auditPruneBatch)
			if err != nil {
				return fmt.Errorf("pruning audit records: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var id, slug string
				if err := rows.Scan(&id, &slug); err != nil {
					return fmt.Errorf("pruning audit records: %w", err)
				}
				if byOrg[id] == nil {
					byOrg[id] = &PrunedOrg{OrgID: id, OrgSlug: slug}
					order = append(order, id)
				}
				byOrg[id].Deleted++
				n++
			}
			if err := rows.Err(); err != nil {
				return fmt.Errorf("pruning audit records: %w", err)
			}
			return nil
		})
		if err != nil || n < auditPruneBatch {
			out := make([]PrunedOrg, 0, len(order))
			for _, id := range order {
				out = append(out, *byOrg[id])
			}
			return out, err
		}
	}
}

// RunAuditPrune prunes on a ticker until ctx is done, like the session sweep.
func (s *Store) RunAuditPrune(ctx context.Context, every time.Duration, log *slog.Logger) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		func() {
			defer recovery.Handle("audit prune")
			pruned, err := s.PruneAudit(ctx)
			// Per org, so an operator can see which org lost how many records.
			for _, p := range pruned {
				log.Info("audit prune", "org_id", p.OrgID, "org", p.OrgSlug, "records_deleted", p.Deleted)
			}
			if err != nil && ctx.Err() == nil {
				log.Error("audit prune failed; will retry on the next tick", "error", err)
			}
		}()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Store) inTx(ctx context.Context, fn func(pgx.Tx) error) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("beginning a custody change: %w", err)
	}
	defer tx.Rollback(ctx)
	if err := fn(tx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("committing a custody change: %w", err)
	}
	return nil
}

// RecordPluginAction writes the audit record for an action a plugin panel
// proposed and the user's own session performed.
//
// It is exported because the plugin bridge lives in the api package. This is
// no longer the only writer of org_audit_log: internal/api/plugins.go writes
// its own row for the operator-facing plugin audit trail (auditPlugin,
// auditPluginTx), with a different column shape (no space_id/space_slug) from
// the insert below. A reader of org_audit_log has to handle both shapes.
//
// The action is stored as "plugin.action" with the plugin's name first in the
// detail, so the plugin is the route the record names — the actor stays the
// user, because the user is who it was done as.
func RecordPluginAction(ctx context.Context, pool *pgxpool.Pool, scope Scope, plugin, detail string) error {
	s := &Store{Pool: pool}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		return audit(ctx, tx, scope, SpaceRef{}, "plugin.action", plugin+" "+detail)
	})
}
