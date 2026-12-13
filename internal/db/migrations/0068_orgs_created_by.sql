-- Any signed-in OIDC user may create an org (#1267). One made by someone other
-- than the instance operator carries no claim value, so no identity-provider
-- group can map into it: it holds only its creator until the operator gives it
-- a claim value. Null
-- passes the unique constraint any number of times and the <> '' check.
alter table orgs alter column claim_value drop not null;

-- Who created the org, counted against PARLEY_MAX_ORGS_PER_USER. It lives on
-- the org rather than in the audit log because audit retention prunes, and
-- rather than in org_members because removing the creator would free a slot.
alter table orgs
    add column created_by uuid references users (id) on delete set null;

-- A self-service org (no claim value, not the default org) has no claim to
-- join by, so a revocation tombstone for someone who never belonged protects
-- nothing and would only let its admin reach an outsider. The application
-- refuses it; this refuses it for a replica still running older code too.
-- Only a revoked insert with no existing row is refused, so an upsert over a
-- real member and every active insert (the creator's own) still go through.
create function refuse_self_service_outsider_tombstone() returns trigger
language plpgsql as $$
begin
    if new.revoked_at is not null
       and exists (select 1 from orgs o where o.id = new.org_id
                   and o.claim_value is null and o.slug <> 'default')
       and not exists (select 1 from org_members m
                       where m.org_id = new.org_id and m.user_id = new.user_id) then
        raise exception 'a self-service org cannot revoke someone who never belonged to it'
            using errcode = 'P0068';
    end if;
    return new;
end $$;

create trigger org_members_self_service_outsider_tombstone
    before insert on org_members
    for each row execute function refuse_self_service_outsider_tombstone();
