-- Sessions.LastEnded reads each space's most recent ended session. Built
-- plainly, not concurrently, because each migration runs in its own transaction.
create index sessions_space_ended_idx on sessions (space_id, ended_at desc) where ended_at is not null;
