insert into session_kinds (kind, provider, display)
values ('core.board', 'core', 'Whiteboard');

create table boards (
    session_id uuid primary key references sessions(id) on delete cascade,
    frozen boolean not null default false,
    -- Highest changed_version among tombstones already evicted. A reader older
    -- than this cannot be brought up to date from board_elements alone.
    evicted_through bigint not null default 0
);

-- A row with deleted_at set is a tombstone: it keeps its content for restore
-- and is never sent to a client. The parent, source and target ids have no
-- foreign key, because the row they name can be evicted first.
create table board_elements (
    session_id uuid not null references boards(session_id) on delete cascade,
    id uuid not null,
    type text not null check (type in ('note', 'text', 'shape', 'sticker', 'section', 'arrow')),
    author_id uuid references users(id) on delete set null,
    link_id uuid references session_links(id) on delete set null,
    parent_id uuid,
    source_id uuid,
    target_id uuid,
    x double precision not null,
    y double precision not null,
    w double precision not null,
    h double precision not null,
    z text collate "C" not null check (char_length(z) between 1 and 64),
    text text not null default '' check (char_length(text) <= 500),
    props jsonb not null default '{}' check (jsonb_typeof(props) = 'object'),
    geo_rev bigint not null default 1,
    text_rev bigint not null default 1,
    style_rev bigint not null default 1,
    gen bigint not null default 1,
    -- sessions.version of the commit that last touched the row.
    changed_version bigint not null,
    created_at timestamptz not null default now(),
    deleted_at timestamptz,
    deleted_by uuid references users(id) on delete set null,
    deleted_batch uuid,
    primary key (session_id, id)
);

create index board_elements_live_idx on board_elements (session_id) where deleted_at is null;

create table board_batches (
    session_id uuid not null references boards(session_id) on delete cascade,
    actor_id uuid not null references users(id) on delete cascade,
    batch_id uuid not null,
    request_hash bytea not null,
    result jsonb not null,
    created_at timestamptz not null default now(),
    primary key (session_id, actor_id, batch_id)
);
