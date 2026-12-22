create table jira_write_attempts (
    org_id uuid not null references orgs(id) on delete cascade,
    cloud_id text not null,
    issue_key text not null,
    field_id text not null,
    attempt_id uuid not null default gen_random_uuid(),
    desired double precision not null,
    started_at timestamptz not null default now(),
    requires_review boolean not null default false,
    primary key (org_id, cloud_id, issue_key, field_id)
);
