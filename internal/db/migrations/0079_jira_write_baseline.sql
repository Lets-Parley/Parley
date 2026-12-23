-- Older replicas can update jira_last_sent without knowing its destination.
alter table stories add column jira_write_baseline jsonb;
