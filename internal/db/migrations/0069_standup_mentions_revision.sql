-- The standup room can signal that private mention lists changed without
-- including the people involved. Old writers also advance the revision.
-- The application publishes normal mention edits. Foreign-key cascades
-- update the revision for subsequent snapshots and do not fan out a frame.
alter table sessions add column standup_mentions_revision bigint not null default 0;

create function bump_standup_mentions_revision() returns trigger
language plpgsql as $$
begin
    if tg_op = 'DELETE' then
        update sessions set standup_mentions_revision = standup_mentions_revision + 1
        where id = old.session_id;
    else
        update sessions set standup_mentions_revision = standup_mentions_revision + 1
        where id = new.session_id;
    end if;
    return null;
end
$$;

create trigger standup_mentions_revision
after insert or delete on standup_mentions
for each row execute function bump_standup_mentions_revision();
