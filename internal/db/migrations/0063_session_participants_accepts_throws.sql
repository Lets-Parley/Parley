-- Whether somebody in a room lets others throw reactions at them. Per room,
-- like the row it lives on; the person sets it for themselves only. A
-- constant default makes this a metadata-only change on Postgres 16.
alter table session_participants
    add column accepts_throws boolean not null default true;
