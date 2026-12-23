-- One live invite link per org (#1397): opening it makes a signed-in person a
-- member. Only the token's hash is kept, so the link is shown once, when it is
-- made. The org is the key, so rotating replaces the row and the old link with
-- it, and there is no list of old links to forget. It has no expiry, like a
-- join code; created_at is how an admin sees its age.
create table org_invites (
    org_id     uuid primary key references orgs (id) on delete cascade,
    token_hash bytea not null unique,
    created_by uuid references users (id) on delete set null,
    created_at timestamptz not null default now()
);
