-- Any signed-in OIDC user may create an org (#1267). One made by someone other
-- than the instance operator carries no claim value, so no identity-provider
-- group can map into it: its members come from invites and manual adds. Null
-- passes the unique constraint any number of times and the <> '' check.
alter table orgs alter column claim_value drop not null;

-- Who created the org, counted against PARLEY_MAX_ORGS_PER_USER. It lives on
-- the org rather than in the audit log because audit retention prunes, and
-- rather than in org_members because removing the creator would free a slot.
alter table orgs
    add column created_by uuid references users (id) on delete set null;

-- A revocation an admin writes for someone who has no membership row yet is a
-- preemptive tombstone: it blocks a future claim-driven join, but the person
-- never belonged. Restoring one deletes it rather than enrolling them, and
-- writing one touches none of their credentials.
alter table org_members
    add column preemptive boolean not null default false;
