-- Keep the name and version reserved after removing the payload.
alter table plugin_bundles add column removed_at timestamptz;
