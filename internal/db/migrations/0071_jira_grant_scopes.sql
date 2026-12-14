-- The scopes Atlassian granted, from the token response's scope string, and
-- an identity for the grant itself. generation rotates on every refresh;
-- grant_generation changes only when the person connects or reconnects (a
-- disconnect deletes the row), so work queued under one grant can tell it
-- is still the grant in force.
alter table jira_user_connections
    add column scopes text[] not null default '{}',
    add column grant_generation uuid not null default gen_random_uuid();
