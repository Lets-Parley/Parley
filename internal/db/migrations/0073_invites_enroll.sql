-- A space or room invite can make the person who opens it a member of the
-- space's org (#1395). Three columns carry that.
--
-- How a membership began. Null is a claim, the legacy backfill or an admin;
-- 'invite' is POST /api/orgs/{org}/spaces/{slug}/enroll. Claim sync never
-- removes a row, so an invite member survives every sign-in, and this is how
-- an admin tells the two apart.
alter table org_members
    add column enrolled_via text check (enrolled_via in ('invite'));

-- Whether an invite may enroll into a claimed org or the default org. A
-- self-service org (no claim value, not the default org) enrolls without it:
-- it has no claim anyone could join by. Off by default, so an instance that
-- upgrades widens nothing until an org admin turns it on.
alter table orgs
    add column invites_enroll boolean not null default false;

-- Whether a handle may enroll. Only the /spaces/{slug}/invite mint sets it,
-- and only from an eight-character code. A handle from the join-code lookup,
-- from an open space or from a six-character code still seats an existing
-- org member, and never enrolls anyone.
alter table space_invite_handles
    add column enrolls boolean not null default false;
