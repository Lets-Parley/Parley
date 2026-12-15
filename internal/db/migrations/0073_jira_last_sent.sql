-- The last number Parley wrote to the story's Jira issue. A value in Jira
-- that differs from the estimate is only overwritten without asking when it
-- is this one: anything else was set in Jira, and the writer is asked first.
alter table stories add column jira_last_sent double precision;
