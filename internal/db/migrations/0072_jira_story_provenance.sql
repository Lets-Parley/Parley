-- Where an imported story came from: the Jira site (cloud id) of the
-- importer's connection and the issue key Jira returned. A story typed by
-- hand has neither, so nothing is ever written back to a free-text ref.
alter table stories
    add column jira_cloud_id text,
    add column jira_key text;

-- The number field a space's estimates map to, and the site it was chosen on.
-- Columns on spaces rather than a table: one optional value per space, set
-- and cleared together, removed with the space.
alter table spaces
    add column jira_cloud_id text,
    add column jira_estimate_field text,
    add constraint spaces_jira_estimate_pair check ((jira_cloud_id is null) = (jira_estimate_field is null));
