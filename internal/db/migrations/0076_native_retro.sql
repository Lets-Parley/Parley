insert into session_kinds (kind, provider, display)
values ('core.retro', 'core', 'Retrospective');

create table retro_boards (
    session_id uuid primary key references sessions(id) on delete cascade,
    schema_version integer not null default 1,
    document jsonb not null check (jsonb_typeof(document) = 'object'),
    updated_at timestamptz not null default now()
);

-- A deleted successor leaves the claim in place so the same commitments
-- cannot be offered a second time.
create table retro_predecessors (
    previous_session_id uuid primary key references sessions(id) on delete cascade,
    session_id uuid unique references sessions(id) on delete set null,
    check (previous_session_id <> session_id)
);
