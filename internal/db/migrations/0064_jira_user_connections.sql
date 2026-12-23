-- One person's Jira Cloud connection in one org (Atlassian OAuth 2.0 3LO).
-- The refresh and access tokens are sealed together with the plugin cipher,
-- bound to the row's id, org and user; neither is stored in plaintext. cloud_id stays null until a
-- site is chosen from sites, the Jira-scoped entries of accessible-resources.
create table jira_user_connections (
    id uuid primary key default gen_random_uuid(),
    org_id uuid not null references orgs(id) on delete cascade,
    user_id uuid not null references users(id) on delete cascade,
    cloud_id text,
    sites jsonb not null default '[]',
    nonce bytea not null,
    ciphertext bytea not null,
    key_id text not null,
    generation uuid not null default gen_random_uuid(),
    needs_reconnect boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (org_id, user_id)
);
