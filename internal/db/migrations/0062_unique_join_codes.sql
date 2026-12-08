-- The landing page's join-code lookup has only the code to go on, so a code
-- must name one space across the whole instance. Duplicates are rare (about
-- N^2/488M) but the index below cannot be built while one exists, so the
-- oldest space keeps its code and every later holder gets a fresh 8-character
-- code from the same alphabet the application uses. Each forced rotation is
-- written to org_audit_log, so an owner can see why their code changed.
--
-- Rotated codes are not restored on rollback. An older binary refuses to start
-- once this migration has run (schema version ahead), so downgrading means
-- restoring a pre-upgrade backup.
do $$
declare
    alphabet constant text := 'ACDEFGHJKMNPQRTUVWXY34679';
    r record;
    code text;
    b bytea;
    v int;
begin
    -- The loop's query is planned against the snapshot taken when it opens,
    -- so a space rotated earlier in the loop still counts as a duplicate of
    -- the oldest holder and is never rotated twice.
    for r in
        select s.id, s.slug, s.org_id, coalesce(o.slug, '') as org_slug
        from spaces s left join orgs o on o.id = s.org_id
        where s.passcode <> ''
          and exists (select 1 from spaces d
                      where d.passcode = s.passcode
                        and (d.created_at, d.id) < (s.created_at, s.id))
        order by s.created_at, s.id
    loop
        loop
            code := '';
            while length(code) < 8 loop
                -- gen_random_uuid is the core CSPRNG. Bytes 6 and 8 carry the
                -- version and variant bits, so they are skipped; values at or
                -- above 250 are rejected so every letter is equally likely.
                b := uuid_send(gen_random_uuid());
                for i in 0..15 loop
                    continue when i in (6, 8);
                    v := get_byte(b, i);
                    if v < 250 and length(code) < 8 then
                        code := code || substr(alphabet, v % 25 + 1, 1);
                    end if;
                end loop;
            end loop;
            exit when not exists (select 1 from spaces where passcode = code);
        end loop;

        update spaces set passcode = code where id = r.id;
        insert into org_audit_log (org_id, org_slug, space_id, space_slug, action, detail)
        values (r.org_id, r.org_slug, r.id, r.slug, 'space.passcode.rotate',
                'join code reissued: it matched another space''s code');
    end loop;
end
$$;

create unique index spaces_passcode_unique on spaces (passcode) where passcode <> '';
