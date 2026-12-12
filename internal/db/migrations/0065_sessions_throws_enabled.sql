-- Whether people in a room may throw reactions at each other. The facilitator
-- sets it for the whole room; seat emotes over one's own seat are unaffected.
-- A constant default makes this a metadata-only change on Postgres 16.
alter table sessions
    add column throws_enabled boolean not null default true;
