-- Each completed ceremony may feed at most one successor per install. Keep
-- the claim if the successor is deleted so an older decision isn't offered
-- again. Both the predecessor's retention and uninstall clean up the claim.
create table plugin_session_predecessors (
    install_id          uuid not null references plugin_installs(id) on delete cascade,
    previous_session_id uuid not null references sessions(id) on delete cascade,
    session_id          uuid unique references sessions(id) on delete set null,
    primary key (install_id, previous_session_id)
);

create index plugin_session_predecessors_previous_idx on plugin_session_predecessors (previous_session_id);

create index sessions_latest_ended_kind_idx on sessions (space_id, kind, ended_at desc, id desc)
    where ended_at is not null;
