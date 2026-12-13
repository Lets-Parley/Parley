-- Rises whenever notification_sounds or announce_throws changes, so a client
-- can tell an older answer from a newer one. The trigger owns the bump, so a
-- pod running older SQL during a rolling upgrade still moves it forward.
alter table users
    add column settings_version bigint not null default 0;

create function users_bump_settings_version() returns trigger
language plpgsql as $$
begin
    if new.notification_sounds is distinct from old.notification_sounds
       or new.announce_throws is distinct from old.announce_throws then
        new.settings_version := old.settings_version + 1;
    end if;
    return new;
end;
$$;

create trigger users_settings_version
    before update of notification_sounds, announce_throws on users
    for each row execute function users_bump_settings_version();
