package store

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrSlugTaken     = errors.New("slug taken")
	ErrNoSpace       = errors.New("no such space")
	ErrQuotaExceeded = errors.New("resource quota exceeded")
	ErrNotMember     = errors.New("not a member of this space")
	ErrNotOwner      = errors.New("not an owner of this space")
	ErrBadRole       = errors.New("unknown role")
	ErrLastOwner     = errors.New("the last owner cannot be demoted or removed")
	ErrBadVisibility = errors.New("unknown visibility")
	// ErrPasscodeTaken: another space already holds this join code. The
	// caller draws a fresh one; a code must name one space instance-wide.
	ErrPasscodeTaken = errors.New("passcode taken")
	slugStrip        = regexp.MustCompile(`[^a-z0-9]+`)
	slugTrim         = regexp.MustCompile(`^-+|-+$`)
)

// Space visibility. 'private' is reachable only by its link or an invitation;
// 'org' is additionally listed to the org's members. The same two values are
// the spaces.visibility CHECK constraint.
//
// The column defaults to 'private' so an upgrade discloses exactly what it
// disclosed the day before. New spaces name their visibility explicitly.
const (
	VisibilityPrivate = "private"
	VisibilityOrg     = "org"
)

type Space struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
	// Passcode is what a non-member must present to join. Empty means
	// the space is open to anyone with the link. Never serialize this to a
	// non-member: handlers pick what to expose.
	Passcode string `json:"-"`
	// Visibility is VisibilityPrivate or VisibilityOrg. Withheld from the
	// wire for the same reason as the passcode: whether a space is listed to
	// its org is the room's business, and the anonymous pre-join view must not
	// gain a field just because this struct did. Handlers pick what to expose.
	Visibility string `json:"-"`
}

// Space roles. An owner may promote, demote and remove; a member may not.
// The same two values are the members.role CHECK constraint.
const (
	RoleOwner  = "owner"
	RoleMember = "member"
)

type Member struct {
	UserID    string `json:"userId"`
	Name      string `json:"name"`
	Spectator bool   `json:"spectator"`
	// Role is RoleOwner or RoleMember. It is safe to show every member: it
	// says who can manage the room, which everyone in the room needs to know.
	Role string `json:"role"`
	// The chosen avatar, so a roster renders the same person the same way the
	// session envelope does.
	AvatarIcon string `json:"avatarIcon"`
}

type Spaces struct {
	Pool *pgxpool.Pool
}

// Slugify turns a display name into a URL slug: "Platform Team" -> "platform-team".
func Slugify(name string) string {
	s := strings.ToLower(strings.TrimSpace(name))
	s = slugStrip.ReplaceAllString(s, "-")
	s = slugTrim.ReplaceAllString(s, "")
	if len(s) > 64 {
		s = strings.Trim(s[:64], "-")
	}
	return s
}

// Create makes a space inside one org. visibility is passed in rather than
// defaulted here because open mode must force VisibilityPrivate: it mints
// anonymous identities, and an org-visible space with no passcode would let
// any visitor walk into any new room.
func (s *Spaces) Create(ctx context.Context, orgID, name, slug, passcode, creatorID, visibility string, limit int) (Space, error) {
	if visibility != VisibilityPrivate && visibility != VisibilityOrg {
		return Space{}, ErrBadVisibility
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Space{}, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "select id from users where id = $1 for update", creatorID); err != nil {
		return Space{}, err
	}
	var count int
	if err := tx.QueryRow(ctx, "select count(*) from spaces where creator_id = $1", creatorID).Scan(&count); err != nil {
		return Space{}, err
	}
	if count >= limit {
		return Space{}, ErrQuotaExceeded
	}
	var sp Space
	err = tx.QueryRow(ctx,
		"insert into spaces (org_id, slug, name, passcode, creator_id, visibility) values ($1, $2, $3, $4, $5, $6) returning id, slug, name, passcode",
		orgID, slug, name, passcode, creatorID, visibility,
	).Scan(&sp.ID, &sp.Slug, &sp.Name, &sp.Passcode)
	if isPasscodeTaken(err) {
		return Space{}, ErrPasscodeTaken
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return Space{}, ErrSlugTaken
	}
	if err != nil {
		return Space{}, err
	}
	if _, err := tx.Exec(ctx, "insert into members (space_id, user_id, role) values ($1, $2, $3)", sp.ID, creatorID, RoleOwner); err != nil {
		return Space{}, err
	}
	return sp, tx.Commit(ctx)
}

// BySlug resolves a slug within one org. A slug is unique inside an org, not
// across the instance, so the org is part of the question.
func (s *Spaces) BySlug(ctx context.Context, orgID, slug string) (Space, error) {
	var sp Space
	err := s.Pool.QueryRow(ctx,
		"select id, slug, name, passcode, visibility from spaces where org_id = $1 and slug = $2", orgID, slug,
	).Scan(&sp.ID, &sp.Slug, &sp.Name, &sp.Passcode, &sp.Visibility)
	if errors.Is(err, pgx.ErrNoRows) {
		return Space{}, ErrNoSpace
	}
	return sp, err
}

// BySlugInOrg resolves an org slug and a space slug together, in one query.
//
// The single statement is the point, not a convenience: this is the anonymous
// link-landing lookup, so a nonexistent org, a space in a different org, and a
// slug that exists nowhere must all fail identically. Resolving the org first
// and the space second would cost one query for a bad org and two for a bad
// slug, and that difference is a cross-org existence oracle no amount of
// matching the response body hides.
func (s *Spaces) BySlugInOrg(ctx context.Context, orgSlug, slug string) (Space, error) {
	var sp Space
	err := s.Pool.QueryRow(ctx, `
		select sp.id, sp.slug, sp.name, sp.passcode, sp.visibility
		from spaces sp join orgs o on o.id = sp.org_id
		where o.slug = $1 and sp.slug = $2`, orgSlug, slug,
	).Scan(&sp.ID, &sp.Slug, &sp.Name, &sp.Passcode, &sp.Visibility)
	if errors.Is(err, pgx.ErrNoRows) {
		return Space{}, ErrNoSpace
	}
	return sp, err
}

// OrgSlugsForMemberSpaceSlug lists the slugs of the orgs the caller belongs to
// that hold a space with this slug, capped at two results.
//
// It is the legacy-link redirect's whole lookup, and the join to org_members is
// the security property rather than a filter for convenience: resolving the
// slug globally and checking membership afterwards would answer differently for
// a slug that exists in an org the caller cannot reach than for one that exists
// nowhere, which is a cross-org existence oracle. Two rows is all the caller of
// this needs — one is a redirect, anything else is not — so the scan stops
// there rather than materializing every collision on the instance.
func (s *Spaces) OrgSlugsForMemberSpaceSlug(ctx context.Context, userID, slug string) ([]string, error) {
	rows, err := s.Pool.Query(ctx, `
		select o.slug
		from spaces sp
		join orgs o on o.id = sp.org_id
		join org_members om on om.org_id = o.id and om.user_id = $1 and om.revoked_at is null
		where sp.slug = $2
		order by o.slug
		limit 2`, userID, slug)
	if err != nil {
		return nil, fmt.Errorf("resolving legacy space slug: %w", err)
	}
	defer rows.Close()
	var orgs []string
	for rows.Next() {
		var org string
		if err := rows.Scan(&org); err != nil {
			return nil, fmt.Errorf("resolving legacy space slug: %w", err)
		}
		orgs = append(orgs, org)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("resolving legacy space slug: %w", err)
	}
	return orgs, nil
}

// SetPasscode replaces the passcode, or clears it to open the space.
// It reports ErrPasscodeTaken when another space holds the code.
func (s *Spaces) SetPasscode(ctx context.Context, spaceID, passcode string) error {
	err := pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "update spaces set passcode = $2 where id = $1", spaceID, passcode); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "delete from space_invite_handles where space_id = $1", spaceID)
		return err
	})
	if isPasscodeTaken(err) {
		return ErrPasscodeTaken
	}
	return err
}

// SetPasscodeAsOwner replaces the passcode on behalf of actorID. Inside one
// transaction it re-checks that the actor is still an unrevoked member of the
// space's org and an owner of the space, so a demotion or revocation that
// lands after the route's middleware cannot slip a change through; it reports
// ErrNotOwner then, or ErrNoSpace if the space was deleted, and writes
// nothing. audit runs in the same transaction and is told whether the space
// had a code before.
//
// Lock order: spaces (for no key update), then org_members (for share), then
// members (for share). The space lock is no key update, not for update: it
// still serializes against deletion and other setters, but lets foreign-key
// checks (key share) through, which custody AddOwner needs: it locks a members
// row and then inserts an audit row referencing the space. The passcode update
// itself stays at no key update, because spaces_passcode_unique is partial and
// so is not a key. Writers checked against it:
//   - Space deletion (Spaces.Delete, custody DeleteSpace, custody purge)
//     deletes the spaces row first and reaches members and org_members by
//     cascade: the same order.
//   - custody.RevokeOrgMember locks the person's spaces (no key update), then
//     deletes their invite handles, then locks the org (no key update),
//     deletes its org invite, then locks org_members, then members: the same
//     order, with the handles, the org and its invite between spaces and
//     org_members.
//   - Spaces.Enroll locks the space (no key update), then an invite handle,
//     then org_members, then members. Its org_members and members inserts take
//     key share on orgs, users and spaces; the space is already held and a
//     purge reaches orgs only after the spaces it must first lock.
//   - Orgs.RedeemInvite touches no space: it locks the org (no key update), then
//     its org invite, then org_members. custody CreateInvite locks the org (no
//     key update), then the invite, then the actor's org_members row (share);
//     RevokeInvite locks the org (no key update), then the invite. A purge locks
//     the org after its spaces and cascades to the invite and org_members.
//   - Spaces.Join locks the space, then org_members, then members.
//   - CreateInviteHandle takes share on the space, then inserts a handle.
//
// Each of these goes spaces, then invite handles, then the org, then its org
// invite, then org_members, then members, skipping the ones it does not
// touch. This function deletes the space's handles right after its space lock:
// a new code, or none, retires every handle minted from the old one, including
// the ones that would enroll.
//   - mutateMembership (SetRole, RemoveMember) lock only members rows. custody
//     AddOwner locks a members row, then takes key share on the space through
//     its audit insert, which no key update does not block.
//   - custody UpdateSpace and ClaimSpace lock spaces first, then insert a new
//     members row: the same order.
func (s *Spaces) SetPasscodeAsOwner(ctx context.Context, spaceID, actorID, passcode string, audit func(tx pgx.Tx, wasProtected bool) error) error {
	err := pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error {
		var orgID, prev string
		err := tx.QueryRow(ctx, "select org_id, passcode from spaces where id = $1 for no key update", spaceID).Scan(&orgID, &prev)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNoSpace
		}
		if err != nil {
			return fmt.Errorf("locking the space: %w", err)
		}
		if _, err := tx.Exec(ctx, "delete from space_invite_handles where space_id = $1", spaceID); err != nil {
			return fmt.Errorf("retiring invite handles: %w", err)
		}
		err = tx.QueryRow(ctx,
			"select 1 from org_members where org_id = $1 and user_id = $2 and revoked_at is null for share",
			orgID, actorID).Scan(new(int))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotOwner
		}
		if err != nil {
			return fmt.Errorf("locking the org membership: %w", err)
		}
		var role string
		err = tx.QueryRow(ctx,
			"select role from members where space_id = $1 and user_id = $2 for share",
			spaceID, actorID).Scan(&role)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && role != RoleOwner) {
			return ErrNotOwner
		}
		if err != nil {
			return fmt.Errorf("locking the space membership: %w", err)
		}
		if _, err := tx.Exec(ctx, "update spaces set passcode = $2 where id = $1", spaceID, passcode); err != nil {
			return err
		}
		return audit(tx, prev != "")
	})
	if isPasscodeTaken(err) {
		return ErrPasscodeTaken
	}
	return err
}

func isPasscodeTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "spaces_passcode_unique"
}

// ByPasscode resolves a join code to its space and the space's org slug, for
// the landing lookup. An open space has an empty code, which never matches.
func (s *Spaces) ByPasscode(ctx context.Context, passcode string) (Space, string, error) {
	var sp Space
	var orgSlug string
	err := s.Pool.QueryRow(ctx, `
		select sp.id, sp.slug, sp.name, sp.passcode, sp.visibility, o.slug
		from spaces sp join orgs o on o.id = sp.org_id
		where sp.passcode = $1 and sp.passcode <> ''`, passcode,
	).Scan(&sp.ID, &sp.Slug, &sp.Name, &sp.Passcode, &sp.Visibility, &orgSlug)
	if errors.Is(err, pgx.ErrNoRows) {
		return Space{}, "", ErrNoSpace
	}
	return sp, orgSlug, err
}

func (s *Spaces) Join(ctx context.Context, spaceID, userID string) error {
	_, err := s.Pool.Exec(ctx, `
		insert into members (space_id, user_id) values ($1, $2)
		on conflict (space_id, user_id) do update set last_seen_at = now()`,
		spaceID, userID)
	return err
}

// IsMemberOrLinkGuest answers the hub's revalidation question — may this user
// still hold a socket on this room? — in one roundtrip. A link guest is by
// design not a member of the room's space, so both predicates have to be
// asked; asking them as two queries doubled the query volume of the
// revalidation loop for the whole connected population to serve the rare case.
func (s *Spaces) IsMemberOrLinkGuest(ctx context.Context, spaceID, sessionID, userID string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `
		select exists (select 1 from members where space_id = $1 and user_id = $3)
		    or exists (
			select 1 from users u join session_links l on l.id = u.link_id
			where u.id = $3 and l.session_id = $2 and l.revoked_at is null and l.expires_at > now())`,
		spaceID, sessionID, userID).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("checking room access: %w", err)
	}
	return ok, nil
}

func (s *Spaces) IsMember(ctx context.Context, spaceID, userID string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx,
		"select exists (select 1 from members where space_id = $1 and user_id = $2)",
		spaceID, userID,
	).Scan(&ok)
	return ok, err
}

// MarkSeen records that a member just opened a space, so the landing page can
// order by real use rather than by when someone joined. Joining already stamps
// the row; without this, a space you created a year ago and open daily would
// sort below one you joined yesterday and never looked at again.
//
// One targeted update on the primary key, and only for a caller already known
// to be a member — the space page is not polled, so this is one write per open.
func (s *Spaces) MarkSeen(ctx context.Context, spaceID, userID string) error {
	_, err := s.Pool.Exec(ctx,
		"update members set last_seen_at = now() where space_id = $1 and user_id = $2",
		spaceID, userID)
	return err
}

// Membership is one space the caller belongs to, as the landing page lists
// them. Deliberately no passcode: this is a list, not a space someone opened.
// last_seen_at orders the list server-side and is not part of the payload —
// nothing on the page shows it.
type Membership struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
	// OrgSlug is the org segment of the space's URL. Slugs are unique inside
	// an org rather than across the instance, so a list entry without it
	// cannot be turned back into a link.
	OrgSlug   string `json:"orgSlug"`
	Protected bool   `json:"protected"`
	// Open counts the space's rounds that have not ended, and Here the
	// distinct people present across them, so the front page can mark a live
	// table without a request per row.
	Open int `json:"open"`
	Here int `json:"here"`
	// KudoWaiting says a thank-you addressed to the caller sits unread in the
	// space. A yes/no, never a count, and only ever the caller's own.
	KudoWaiting bool `json:"kudoWaiting"`
}

// ForUser lists the caller's own spaces, most recently active first, each with
// its open rounds and who is at them. window must be the presence window
// (Presence.Window): "here" means exactly what the room itself means by it,
// a presence row refreshed inside that window, counted once per person
// however many open rounds they sit at. Still one query.
func (s *Spaces) ForUser(ctx context.Context, userID string, window time.Duration) ([]Membership, error) {
	rows, err := s.Pool.Query(ctx, `
		select sp.slug, sp.name, o.slug, sp.passcode <> '',
			(select count(*) from sessions se
				where se.space_id = sp.id and se.ended_at is null),
			(select count(distinct pr.user_id) from session_presence pr
				join sessions se on se.id = pr.session_id
				where se.space_id = sp.id and se.ended_at is null
				and pr.seen_at > now() - $2::interval),
			-- Uses kudos_unseen_by_recipient_idx (to_user_id, space_id) where
			-- seen_at is null, added by 0046_kudo_unseen_idx.sql.
			exists (select 1 from kudos k where k.space_id = sp.id
				and k.to_user_id = $1 and k.seen_at is null)
		from members m
		join spaces sp on sp.id = m.space_id
		join orgs o on o.id = sp.org_id
		where m.user_id = $1
		order by m.last_seen_at desc, sp.name`, userID, window.String())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	spaces := []Membership{}
	for rows.Next() {
		var sp Membership
		if err := rows.Scan(&sp.Slug, &sp.Name, &sp.OrgSlug, &sp.Protected, &sp.Open, &sp.Here, &sp.KudoWaiting); err != nil {
			return nil, err
		}
		spaces = append(spaces, sp)
	}
	return spaces, rows.Err()
}

func (s *Spaces) Roster(ctx context.Context, spaceID string) ([]Member, error) {
	rows, err := s.Pool.Query(ctx, `
		select m.user_id, u.name, m.spectator, m.role, u.avatar_icon
		from members m join users u on u.id = m.user_id
		where m.space_id = $1
		order by u.name`, spaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	members := []Member{}
	for rows.Next() {
		var m Member
		if err := rows.Scan(&m.UserID, &m.Name, &m.Spectator, &m.Role, &m.AvatarIcon); err != nil {
			return nil, err
		}
		members = append(members, m)
	}
	return members, rows.Err()
}

// RoleOf reports the caller's standing in a space. A non-member is
// ErrNotMember rather than an empty role, so no caller can mistake "not here"
// for "here without privileges".
func (s *Spaces) RoleOf(ctx context.Context, spaceID, userID string) (string, error) {
	var role string
	err := s.Pool.QueryRow(ctx,
		"select role from members where space_id = $1 and user_id = $2", spaceID, userID,
	).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotMember
	}
	if err != nil {
		return "", fmt.Errorf("reading member role: %w", err)
	}
	return role, nil
}

// SetRole promotes or demotes a member. It refuses to demote the last owner:
// a space with nobody who can manage it can never be recovered, and that is
// true whether the demotion is aimed at someone else or at oneself.
func (s *Spaces) SetRole(ctx context.Context, spaceID, userID, role string) error {
	if role != RoleOwner && role != RoleMember {
		return ErrBadRole
	}
	return s.mutateMembership(ctx, spaceID, userID, func(tx pgx.Tx, current string, owners int) error {
		if current == RoleOwner && role != RoleOwner && owners < 2 {
			return ErrLastOwner
		}
		if current == role {
			return nil
		}
		_, err := tx.Exec(ctx, "update members set role = $3 where space_id = $1 and user_id = $2", spaceID, userID, role)
		if err != nil {
			return fmt.Errorf("updating member role: %w", err)
		}
		return nil
	})
}

// RemoveMember revokes membership. Access is checked against this table on
// every request, so the removal takes effect on the member's next one.
func (s *Spaces) RemoveMember(ctx context.Context, spaceID, userID string) error {
	return s.mutateMembership(ctx, spaceID, userID, func(tx pgx.Tx, current string, owners int) error {
		if current == RoleOwner && owners < 2 {
			return ErrLastOwner
		}
		_, err := tx.Exec(ctx, "delete from members where space_id = $1 and user_id = $2", spaceID, userID)
		if err != nil {
			return fmt.Errorf("removing member: %w", err)
		}
		// An open round that still waited for this person would never complete:
		// their vote can no longer arrive. Drop them from every in-flight
		// roster in this space so the next vote's cheap completion check sees
		// the updated pending set without rebuilding eligibility.
		if _, err := tx.Exec(ctx, `
			delete from round_voters rv
			using stories st
			join sessions s on s.id = st.session_id
			where rv.story_id = st.id and rv.user_id = $1 and s.space_id = $2`,
			userID, spaceID); err != nil {
			return fmt.Errorf("dropping the member from open rounds: %w", err)
		}
		// session_participants outlives membership. A later selectStory/reset
		// snapshots from that table; leaving the departed person there would
		// put them back into round_voters and wedge every subsequent round.
		if _, err := tx.Exec(ctx, `
			delete from session_participants sp
			using sessions s
			where sp.session_id = s.id and sp.user_id = $1 and s.space_id = $2`,
			userID, spaceID); err != nil {
			return fmt.Errorf("dropping the member from session rosters: %w", err)
		}
		return nil
	})
}

// mutateMembership runs fn against a locked view of the space's membership,
// handing it the target's current role and the space's owner count. The lock
// is what makes the last-owner guard real: two owners demoting each other at
// the same instant would otherwise each see the other and both succeed.
func (s *Spaces) mutateMembership(ctx context.Context, spaceID, userID string, fn func(pgx.Tx, string, int) error) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("beginning membership change: %w", err)
	}
	defer tx.Rollback(ctx)

	var current string
	var owners int
	// One locking pass over the space's rows: the count and the target's role
	// are read from the same snapshot nobody else can move underneath us.
	rows, err := tx.Query(ctx, "select user_id, role from members where space_id = $1 order by user_id for update", spaceID)
	if err != nil {
		return fmt.Errorf("locking space membership: %w", err)
	}
	found := false
	for rows.Next() {
		var id, role string
		if err := rows.Scan(&id, &role); err != nil {
			rows.Close()
			return fmt.Errorf("reading space membership: %w", err)
		}
		if role == RoleOwner {
			owners++
		}
		if id == userID {
			current, found = role, true
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("reading space membership: %w", err)
	}
	if !found {
		return ErrNotMember
	}
	if err := fn(tx, current, owners); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Rename changes the display name. The slug is deliberately left alone: it is
// in every invite link anyone has already pasted into a chat, and a rename is
// not a good enough reason to break those. So the URL keeps the original name
// and the page shows the new one.
func (s *Spaces) Rename(ctx context.Context, spaceID, name string) error {
	tag, err := s.Pool.Exec(ctx, "update spaces set name = $2 where id = $1", spaceID, name)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNoSpace
	}
	return nil
}

// Delete removes a space and everything under it. Sessions, stories, standup
// rows, presence and memberships all hang off it with `on delete cascade`, so
// this one statement is the whole teardown — there is no order to get wrong
// and no second pass that can be interrupted halfway.
//
// It is genuinely irreversible: there is no deleted_at to undo, because a
// soft-deleted space still holds the slug and would have to be reasoned about
// by every query that resolves one.
func (s *Spaces) Delete(ctx context.Context, spaceID string) error {
	tag, err := s.Pool.Exec(ctx, "delete from spaces where id = $1", spaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNoSpace
	}
	return nil
}

// InviteHandleLifetime bounds an invite handle. It covers one sign-in round
// trip, which takes seconds — anything longer is a live capability on a space
// sitting in a browser for no reason.
const InviteHandleLifetime = 5 * time.Minute

// CreateInviteHandle records a minted handle against one space. Only the
// digest is stored, the same way session_links stores a link token: the handle
// itself exists in exactly one HTTP response and nowhere else. enrolls marks a
// handle that may also enroll its holder in the org (see Enroll); only the
// space's own mint door, given an eight-character code, sets it.
//
// passcode is the code the caller checked. The insert happens only while the
// space still holds it, under a share lock on the space, so a rotation that
// lands between the check and the insert either waits for this handle (and
// then deletes it) or leaves nothing to insert: it reports false then.
func (s *Spaces) CreateInviteHandle(ctx context.Context, spaceID, passcode string, tokenHash []byte, expiresAt time.Time, enrolls bool) (bool, error) {
	tag, err := s.Pool.Exec(ctx, `
		insert into space_invite_handles (token_hash, space_id, expires_at, enrolls)
		select $1, sp.id, $3, $4 from spaces sp where sp.id = $2 and sp.passcode = $5
		for share`,
		tokenHash, spaceID, expiresAt, enrolls, passcode)
	if err != nil {
		return false, fmt.Errorf("creating an invite handle: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	// Opportunistic sweep of handles nobody came back for. A spent one is
	// already gone — redemption deletes it — so this only ever removes rows
	// that could no longer be redeemed anyway.
	s.Pool.Exec(ctx, "delete from space_invite_handles where expires_at <= now()")
	return true, nil
}

// RedeemInviteHandle spends a handle against one space, reporting whether it
// was good for that space.
//
// The delete is the whole check, deliberately: reading the row and marking it
// afterwards would let two concurrent redemptions both see it unspent and both
// be admitted. Here the second request blocks on the row lock, re-reads the
// committed row, finds it gone and matches nothing. The space id is part of
// the WHERE rather than something the caller compares afterwards, so a handle
// for one space can never be spent against another — including a same-named
// space in a different org, since a slug is unique only inside one.
func (s *Spaces) RedeemInviteHandle(ctx context.Context, spaceID string, tokenHash []byte) (bool, error) {
	tag, err := s.Pool.Exec(ctx,
		"delete from space_invite_handles where token_hash = $1 and space_id = $2 and expires_at > now()",
		tokenHash, spaceID)
	if err != nil {
		return false, fmt.Errorf("redeeming an invite handle: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// SetVisibility moves a space between 'private' and 'org'. It deliberately
// touches nothing else — the passcode above all — because org visibility
// governs discovery and never entry: "listed in the directory but still behind
// its passcode" has to be a state a space can be in, and neither this nor
// SetPasscode may silently strip the other.
func (s *Spaces) SetVisibility(ctx context.Context, spaceID, visibility string) error {
	if visibility != VisibilityPrivate && visibility != VisibilityOrg {
		return ErrBadVisibility
	}
	tag, err := s.Pool.Exec(ctx, "update spaces set visibility = $2 where id = $1", spaceID, visibility)
	if err != nil {
		return fmt.Errorf("updating space visibility: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNoSpace
	}
	return nil
}

// OrgSpace is one row of an org's directory. Deliberately no passcode: this is
// a list of doors, not a space someone has been admitted to. Protected says
// whether the door needs a code, which is what the page needs to know whether
// to offer "Join" or "Enter the passcode"; Member says the caller is already
// inside.
type OrgSpace struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
	// Visibility is VisibilityOrg or VisibilityPrivate. A private row can only
	// be one the caller belongs to — that is what the query below guarantees.
	Visibility string `json:"visibility"`
	Protected  bool   `json:"protected"`
	Member     bool   `json:"member"`
	// ID and Role are for the handler, never sent: Role is the caller's role
	// in a space they belong to, empty otherwise.
	ID   string `json:"-"`
	Role string `json:"-"`
}

// MemberPreview is one face on a directory row.
type MemberPreview struct {
	UserID     string `json:"userId"`
	Name       string `json:"name"`
	AvatarHue  int    `json:"avatarHue"`
	AvatarIcon string `json:"avatarIcon"`
}

// SpaceMembers is a space's head count and the first few of them by name.
type SpaceMembers struct {
	Count   int
	Preview []MemberPreview
}

// MembersPreview counts each space's members and names the first max by name,
// in one query for every space asked about. Link holders are left out of both:
// a redeemed link is a capability on one room, not a member of the team.
func (s *Spaces) MembersPreview(ctx context.Context, spaceIDs []string, max int) (map[string]SpaceMembers, error) {
	rows, err := s.Pool.Query(ctx, `
		select space_id, user_id, name, avatar_icon, n from (
		    select m.space_id::text, m.user_id::text, u.name, u.avatar_icon,
		           count(*) over (partition by m.space_id) as n,
		           row_number() over (partition by m.space_id order by u.name, u.id) as rn
		    from members m join users u on u.id = m.user_id
		    where m.space_id = any($1::uuid[]) and u.link_id is null) x
		where rn <= $2
		order by space_id, rn`, spaceIDs, max)
	if err != nil {
		return nil, fmt.Errorf("previewing members: %w", err)
	}
	defer rows.Close()
	out := map[string]SpaceMembers{}
	for rows.Next() {
		var id string
		var m MemberPreview
		var n int
		if err := rows.Scan(&id, &m.UserID, &m.Name, &m.AvatarIcon, &n); err != nil {
			return nil, fmt.Errorf("previewing members: %w", err)
		}
		m.AvatarHue = AvatarHue(m.UserID)
		sm := out[id]
		sm.Count = n
		sm.Preview = append(sm.Preview, m)
		out[id] = sm
	}
	return out, rows.Err()
}

// Page sizes for the org directory. The default is what a caller that asks
// for nothing gets; the maximum is the most one request will ever return,
// however large a number is asked for.
const (
	DirectoryPageSize    = 50
	DirectoryMaxPageSize = 200
)

// ClampDirectoryPageSize turns whatever a caller asked for into a page size
// this endpoint will actually serve: nothing asked for means the default, and
// more than the maximum means the maximum. It clamps rather than refusing so
// an over-large ask still gets an answer — the bound is the server's promise
// about its own work, not a rule the caller has broken.
func ClampDirectoryPageSize(limit int) int {
	if limit <= 0 {
		return DirectoryPageSize
	}
	if limit > DirectoryMaxPageSize {
		return DirectoryMaxPageSize
	}
	return limit
}

// ErrBadCursor is an `after` value this build did not mint. Cursors are
// opaque, so the only honest answer is to refuse rather than to guess at a
// starting point and silently begin somewhere else in the list.
var ErrBadCursor = errors.New("store: malformed directory cursor")

// OrgSpacePage is one page of an org's directory, plus the cursor that asks
// for the page after it. Next is empty when this page is the end of the list.
type OrgSpacePage struct {
	Spaces []OrgSpace `json:"spaces"`
	Next   string     `json:"next,omitempty"`
}

// DirectoryCursor is the position of the last row of a page, encoded as an
// opaque string. It is a keyset and not an offset because rows are created
// and archived while somebody is paging: an offset re-counts the list on
// every request, so a space added ahead of the reader pushes one row across
// the boundary and it is never seen, and one removed shows a row twice.
// (name, slug) is exactly the sort key, and slug is unique, so it names one
// row and the row after it is always well defined.
func encodeCursor(name, slug string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(name + "\x00" + slug))
}

func decodeCursor(cursor string) (name, slug string, err error) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return "", "", ErrBadCursor
	}
	name, slug, found := strings.Cut(string(raw), "\x00")
	if !found || slug == "" {
		return "", "", ErrBadCursor
	}
	return name, slug, nil
}

// ForOrg lists what one caller may see of one org: every org-visible space,
// plus every space they are a member of, private ones included. An archived
// space is in neither half — that is what archiving is for, and it is the only
// thing the flag does: the space, its members and its history are untouched
// and it is still reachable by its own URL.
//
// The membership half is a member check and not an authorship one on purpose.
// Somebody added to a private space has to keep finding it here after the
// person who created it has left, and the creator who was later removed must
// stop seeing it — creator_id answers neither question.
//
// The org id comes from requireOrgMember rather than from the URL, and the
// membership join carries the caller's own id, so no row here can name a space
// in an org the caller is outside or a private space they are not in. That is
// true of every page: the disclosure rule is in the where clause, and paging
// only ever narrows what it already allowed, so a later page can no more leak
// a private space than the first one can.
//
// limit is clamped rather than rejected, so an absurd ask is answered with the
// maximum instead of an error. after is a cursor from a previous page.
func (s *Spaces) ForOrg(ctx context.Context, orgID, userID, after string, limit int) (OrgSpacePage, error) {
	limit = ClampDirectoryPageSize(limit)
	var afterName, afterSlug *string
	if after != "" {
		name, slug, err := decodeCursor(after)
		if err != nil {
			return OrgSpacePage{}, err
		}
		afterName, afterSlug = &name, &slug
	}
	// One row more than asked for: whether it exists is the whole of "is
	// there a page after this one", and it costs nothing over the index.
	rows, err := s.Pool.Query(ctx, `
		select sp.slug, sp.name, sp.visibility, sp.passcode <> '', m.user_id is not null,
		       sp.id::text, coalesce(m.role, '')
		from spaces sp
		left join members m on m.space_id = sp.id and m.user_id = $2
		where sp.org_id = $1 and sp.archived_at is null
		  and (sp.visibility = $3 or m.user_id is not null)
		  and ($4::text is null or (sp.name, sp.slug) > ($4, $5))
		order by sp.name, sp.slug
		limit $6`, orgID, userID, VisibilityOrg, afterName, afterSlug, limit+1)
	if err != nil {
		return OrgSpacePage{}, fmt.Errorf("listing the org directory: %w", err)
	}
	defer rows.Close()
	page := OrgSpacePage{Spaces: []OrgSpace{}}
	for rows.Next() {
		var sp OrgSpace
		if err := rows.Scan(&sp.Slug, &sp.Name, &sp.Visibility, &sp.Protected, &sp.Member, &sp.ID, &sp.Role); err != nil {
			return OrgSpacePage{}, fmt.Errorf("listing the org directory: %w", err)
		}
		page.Spaces = append(page.Spaces, sp)
	}
	if err := rows.Err(); err != nil {
		return OrgSpacePage{}, fmt.Errorf("listing the org directory: %w", err)
	}
	if len(page.Spaces) > limit {
		page.Spaces = page.Spaces[:limit]
		last := page.Spaces[limit-1]
		page.Next = encodeCursor(last.Name, last.Slug)
	}
	return page, nil
}
