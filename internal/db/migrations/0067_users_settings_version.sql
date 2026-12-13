-- Bumped by every write of notification_sounds or announce_throws, so a
-- client can tell an older answer from a newer one.
alter table users
    add column settings_version bigint not null default 0;
