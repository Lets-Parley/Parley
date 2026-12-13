// Package store contains the Postgres queries for Parley's persistent records,
// from organizations and spaces to sessions, presence, and plugin data.
package store

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// DefaultOrgSlug names the org every space lands in until an instance is
// actually divided into several. The migration creates it, so it is always
// there to resolve.
const DefaultOrgSlug = "default"

// Org roles. An admin manages the org's membership and its spaces; a member
// belongs to it and nothing more. The same two values are the org_members.role
// CHECK constraint.
const (
	OrgRoleAdmin  = "admin"
	OrgRoleMember = "member"
)

var ErrNoOrg = errors.New("no such org")

// ErrNotOrgMember is what a lookup reports for someone outside an org. It is
// distinct from ErrNoOrg so a caller cannot mistake "there is no such org" for
// "you are not in it" — the HTTP surface answers both with the same 404, but
// the store keeps them apart.
var ErrNotOrgMember = errors.New("not a member of this org")

// Org is a tenant: a set of people, and the spaces those people own. Org
// membership is deliberately not space membership — it decides what someone
// can find, not what they can join.
type Org struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
}

type Orgs struct {
	Pool *pgxpool.Pool
}

func (o *Orgs) BySlug(ctx context.Context, slug string) (Org, error) {
	var org Org
	err := o.Pool.QueryRow(ctx, "select id, slug, name from orgs where slug = $1", slug).
		Scan(&org.ID, &org.Slug, &org.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return Org{}, ErrNoOrg
	}
	if err != nil {
		return Org{}, fmt.Errorf("reading org: %w", err)
	}
	return org, nil
}

// MembershipBySlug resolves an org by slug and the caller's live role in it in
// one round trip. A missing org is ErrNoOrg; an org the caller does not belong
// to is ErrNotOrgMember — the HTTP layer answers both with the same 404, but
// the store keeps them apart the way RoleOf and BySlug do.
func (o *Orgs) MembershipBySlug(ctx context.Context, slug, userID string) (Org, string, error) {
	var org Org
	var role *string
	err := o.Pool.QueryRow(ctx, `
		select o.id, o.slug, o.name, m.role
		from orgs o
		left join org_members m on m.org_id = o.id and m.user_id = $2 and m.revoked_at is null
		where o.slug = $1`, slug, userID).Scan(&org.ID, &org.Slug, &org.Name, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		return Org{}, "", ErrNoOrg
	}
	if err != nil {
		return Org{}, "", fmt.Errorf("resolving org membership: %w", err)
	}
	if role == nil {
		return Org{}, "", ErrNotOrgMember
	}
	return org, *role, nil
}

// BySpaceID resolves the org that owns a space.
//
// It exists for the surfaces that are addressed by a room rather than by an
// org: a link guest holds no org membership at all, so the only org it can be
// told about is the one its own room belongs to, and that has to be read from
// the room rather than defaulted.
func (o *Orgs) BySpaceID(ctx context.Context, spaceID string) (Org, error) {
	var org Org
	err := o.Pool.QueryRow(ctx, `
		select o.id, o.slug, o.name
		from orgs o
		join spaces s on s.org_id = o.id
		where s.id = $1`, spaceID).Scan(&org.ID, &org.Slug, &org.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return Org{}, ErrNoOrg
	}
	if err != nil {
		return Org{}, fmt.Errorf("reading the org of space %s: %w", spaceID, err)
	}
	return org, nil
}

// Default resolves the org every caller belongs to until an instance grows a
// second one.
func (o *Orgs) Default(ctx context.Context) (Org, error) {
	return o.BySlug(ctx, DefaultOrgSlug)
}

// AddMember enrols someone, or restores a membership that was revoked. The
// role is re-applied on conflict so a re-add is not silently a no-op that
// leaves an old role in place.
func (o *Orgs) AddMember(ctx context.Context, orgID, userID, role string) error {
	if role != OrgRoleAdmin && role != OrgRoleMember {
		return ErrBadRole
	}
	_, err := o.Pool.Exec(ctx, `
		insert into org_members (org_id, user_id, role) values ($1, $2, $3)
		on conflict (org_id, user_id) do update set role = excluded.role, revoked_at = null, preemptive = false`,
		orgID, userID, role)
	if err != nil {
		return fmt.Errorf("adding an org member: %w", err)
	}
	return nil
}

// IsMember answers whether someone currently belongs to an org. A revoked row
// is not a membership: revocation is a stamp rather than a delete, so custody
// history survives someone being removed.
func (o *Orgs) IsMember(ctx context.Context, orgID, userID string) (bool, error) {
	var ok bool
	err := o.Pool.QueryRow(ctx,
		"select exists (select 1 from org_members where org_id = $1 and user_id = $2 and revoked_at is null)",
		orgID, userID).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("checking org membership: %w", err)
	}
	return ok, nil
}

// RoleOf reports the caller's standing in an org, or ErrNotOrgMember. A
// revoked row is not a membership, the same reading IsMember takes.
func (o *Orgs) RoleOf(ctx context.Context, orgID, userID string) (string, error) {
	var role string
	err := o.Pool.QueryRow(ctx,
		"select role from org_members where org_id = $1 and user_id = $2 and revoked_at is null",
		orgID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotOrgMember
	}
	if err != nil {
		return "", fmt.Errorf("reading org role: %w", err)
	}
	return role, nil
}

// CreatorStanding locks userID's users row for the rest of tx, then reports
// whether they are an active admin of the default org (the instance operator)
// and whether their default-org membership was revoked. Read after the lock,
// a demotion or revocation that committed while a create waited is honored.
func (o *Orgs) CreatorStanding(ctx context.Context, tx pgx.Tx, defaultOrgID, userID string) (operator, revoked bool, err error) {
	if _, err := tx.Exec(ctx, "select 1 from users where id = $1 for update", userID); err != nil {
		return false, false, fmt.Errorf("locking the org creator: %w", err)
	}
	err = tx.QueryRow(ctx, `
		select coalesce(bool_or(role = 'admin' and revoked_at is null), false),
		       coalesce(bool_or(revoked_at is not null), false)
		from org_members where org_id = $1 and user_id = $2`,
		defaultOrgID, userID).Scan(&operator, &revoked)
	if err != nil {
		return false, false, fmt.Errorf("reading the org creator's standing: %w", err)
	}
	return operator, revoked, nil
}

// OrgMembership is one org the caller belongs to, as the org switcher lists
// them. The role rides along so a client can offer the admin surface without a
// second request per org.
type OrgMembership struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
	Role string `json:"role"`
}

// ForUser lists the orgs someone currently belongs to, by name. An empty list
// is a real answer: a signed-in account whose claims matched no org belongs
// nowhere, and the client shows it the dead-end rather than an empty switcher.
func (o *Orgs) ForUser(ctx context.Context, userID string) ([]OrgMembership, error) {
	rows, err := o.Pool.Query(ctx, `
		select o.slug, o.name, m.role
		from org_members m join orgs o on o.id = m.org_id
		where m.user_id = $1 and m.revoked_at is null
		order by o.name`, userID)
	if err != nil {
		return nil, fmt.Errorf("listing orgs: %w", err)
	}
	defer rows.Close()
	orgs := []OrgMembership{}
	for rows.Next() {
		var m OrgMembership
		if err := rows.Scan(&m.Slug, &m.Name, &m.Role); err != nil {
			return nil, fmt.Errorf("listing orgs: %w", err)
		}
		orgs = append(orgs, m)
	}
	return orgs, rows.Err()
}

// ByClaimValues resolves the orgs an identity provider's claim values map to.
// Matching is exact and case-sensitive, and a value no org registered maps to
// nothing: a claim never creates an org.
func (o *Orgs) ByClaimValues(ctx context.Context, values []string) ([]Org, error) {
	if len(values) == 0 {
		return nil, nil
	}
	rows, err := o.Pool.Query(ctx,
		"select id, slug, name from orgs where claim_value = any($1)", values)
	if err != nil {
		return nil, fmt.Errorf("reading orgs by claim: %w", err)
	}
	defer rows.Close()
	var orgs []Org
	for rows.Next() {
		var org Org
		if err := rows.Scan(&org.ID, &org.Slug, &org.Name); err != nil {
			return nil, fmt.Errorf("reading orgs by claim: %w", err)
		}
		orgs = append(orgs, org)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading orgs by claim: %w", err)
	}
	return orgs, nil
}

// GrantMember enrols someone from something they carry rather than something
// an admin did: an identity-provider claim, or open mode's single org. It
// leaves an existing row entirely alone, which is what makes revocation stick
// — the claim arrives again on every sign-in, so a grant that cleared
// revoked_at would undo an admin's removal at the next login. AddMember is the
// deliberate, admin-driven counterpart that does restore.
func (o *Orgs) GrantMember(ctx context.Context, orgID, userID, role string) error {
	if role != OrgRoleAdmin && role != OrgRoleMember {
		return ErrBadRole
	}
	_, err := o.Pool.Exec(ctx, `
		insert into org_members (org_id, user_id, role) values ($1, $2, $3)
		on conflict (org_id, user_id) do nothing`,
		orgID, userID, role)
	if err != nil {
		return fmt.Errorf("granting org membership: %w", err)
	}
	return nil
}

// GrantAdmin makes someone an admin from server configuration alone: it is the
// bootstrap path, and the only way a fresh or upgraded instance mints its
// first org admin. Unlike GrantMember it promotes an existing row, because
// 0021_orgs.sql already backfilled every existing account into the default org
// as a member — leaving that row alone would make the setting inert precisely
// where it is most needed.
//
// A revoked row is still untouched, and reported as not granted. Config is a
// stronger signal than a claim, but resurrecting an account an admin
// deliberately removed is worse than refusing: whoever set the variable can
// also un-revoke on purpose.
func (o *Orgs) GrantAdmin(ctx context.Context, orgID, userID string) (bool, error) {
	var granted bool
	err := o.Pool.QueryRow(ctx, `
		insert into org_members (org_id, user_id, role) values ($1, $2, $3)
		on conflict (org_id, user_id) do update set role = excluded.role
		where org_members.revoked_at is null
		returning true`,
		orgID, userID, OrgRoleAdmin).Scan(&granted)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("granting org admin: %w", err)
	}
	return granted, nil
}

// SetClaimValue points an org at the identity-provider claim value that maps
// to it. It is the bootstrap path: without it a fresh OIDC instance has no org
// any token's claim matches, so nobody is ever a member of anything.
func (o *Orgs) SetClaimValue(ctx context.Context, slug, claimValue string) error {
	if claimValue == "" {
		return errors.New("an org's claim value may not be empty: it would match every token that lacks the claim")
	}
	tag, err := o.Pool.Exec(ctx, "update orgs set claim_value = $2 where slug = $1", slug, claimValue)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		// Name the holder, so the operator knows which org to re-point.
		var holder string
		_ = o.Pool.QueryRow(ctx, "select slug from orgs where claim_value = $1", claimValue).Scan(&holder)
		return fmt.Errorf("claim value %q already belongs to org %q: %w", claimValue, holder, ErrClaimValueTaken)
	}
	if err != nil {
		return fmt.Errorf("setting an org claim value: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNoOrg
	}
	return nil
}

// Errors Create reports. The two conflicts are told apart so the caller can
// name the field; the rest are input the caller can fix.
var (
	ErrOrgSlugTaken    = errors.New("an org already has this slug")
	ErrClaimValueTaken = errors.New("an org already has this claim value")
	ErrBadOrgSlug      = errors.New("slug must be 1-64 lowercase letters, digits or hyphens, starting and ending with a letter or digit")
	ErrBadOrgName      = errors.New("name must be 1-64 characters, visible, with no control characters")
	ErrOrgCapReached   = errors.New("you have created as many orgs as this instance allows")
	ErrBadClaimValue   = errors.New("claim value must be 1-256 characters with no leading or trailing whitespace or control or invisible characters, and not a reserved value")
)

// MaxClaimValueLen caps an org's claim value. It is matched exactly against
// what the identity provider sends, so anything longer is a mistake.
const MaxClaimValueLen = 256

// orgSlugPattern is the orgs.slug CHECK constraint in 0021_orgs.sql.
var orgSlugPattern = regexp.MustCompile(`^([a-z0-9][a-z0-9-]{0,62}[a-z0-9]|[a-z0-9])$`)

// NewOrg is what Create inserts.
type NewOrg struct {
	Slug       string
	Name       string
	ClaimValue string
	// Admin, when set, is enrolled as the org's first admin in the same
	// transaction, and recorded as the org's creator.
	Admin string
	// Cap, when positive, refuses the create once Admin has created that many
	// orgs. An empty ClaimValue stores no claim value at all.
	Cap int
}

// Create inserts an org inside the caller's transaction, so the caller can
// audit it in the same commit. It writes one membership, the first admin's,
// and only when n.Admin is set. A slug or claim value already in use is reported by the
// unique constraint rather than checked first, so two concurrent creates
// cannot both pass. "default" is refused as a claim value: it is the default
// org's placeholder, and a configured PARLEY_DEFAULT_ORG_CLAIM is the default
// org's claim value, so the unique constraint refuses that one.
func (o *Orgs) Create(ctx context.Context, tx pgx.Tx, n NewOrg) (Org, error) {
	n.Name = strings.TrimSpace(n.Name)
	if !orgSlugPattern.MatchString(n.Slug) {
		return Org{}, ErrBadOrgSlug
	}
	if l := utf8.RuneCountInString(n.Name); l < 1 || l > 64 || badName(n.Name) {
		return Org{}, ErrBadOrgName
	}
	if n.ClaimValue != strings.TrimSpace(n.ClaimValue) ||
		utf8.RuneCountInString(n.ClaimValue) > MaxClaimValueLen || n.ClaimValue == DefaultOrgSlug ||
		hasHiddenRunes(n.ClaimValue) {
		return Org{}, ErrBadClaimValue
	}
	if n.Cap > 0 {
		// Locking the creator's row serializes their concurrent creates. The
		// count is its own statement so its snapshot is taken after the lock
		// is held, and sees the insert of the create it waited behind.
		if _, err := tx.Exec(ctx, "select 1 from users where id = $1 for update", n.Admin); err != nil {
			return Org{}, fmt.Errorf("locking the org creator: %w", err)
		}
		var created int
		if err := tx.QueryRow(ctx, "select count(*) from orgs where created_by = $1", n.Admin).Scan(&created); err != nil {
			return Org{}, fmt.Errorf("counting the orgs a user created: %w", err)
		}
		if created >= n.Cap {
			return Org{}, ErrOrgCapReached
		}
	}
	org := Org{Slug: n.Slug, Name: n.Name}
	err := tx.QueryRow(ctx,
		"insert into orgs (slug, name, claim_value, created_by) values ($1, $2, nullif($3, ''), nullif($4, '')::uuid) returning id",
		n.Slug, n.Name, n.ClaimValue, n.Admin).Scan(&org.ID)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		switch pgErr.ConstraintName {
		case "orgs_slug_key":
			return Org{}, ErrOrgSlugTaken
		case "orgs_claim_value_key":
			return Org{}, ErrClaimValueTaken
		}
	}
	if err != nil {
		return Org{}, fmt.Errorf("creating an org: %w", err)
	}
	if n.Admin != "" {
		if _, err := tx.Exec(ctx,
			"insert into org_members (org_id, user_id, role) values ($1, $2, $3)",
			org.ID, n.Admin, OrgRoleAdmin); err != nil {
			return Org{}, fmt.Errorf("enrolling an org's first admin: %w", err)
		}
	}
	return org, nil
}

// hasHiddenRunes reports control characters (NUL and newlines included) and
// invisible format characters such as U+200B: a value carrying one looks like
// another value, which on a claim is a lookalike of a group someone trusts.
func hasHiddenRunes(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool {
		return unicode.IsControl(r) || unicode.Is(unicode.Cf, r)
	})
}

// badName refuses control characters and a name with nothing visible in it.
// Format characters are allowed inside visible text: ZWNJ and ZWJ are part of
// Persian and Indic spelling and of emoji sequences.
func badName(s string) bool {
	return strings.ContainsFunc(s, unicode.IsControl) ||
		strings.TrimFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.Is(unicode.Cf, r) }) == ""
}
