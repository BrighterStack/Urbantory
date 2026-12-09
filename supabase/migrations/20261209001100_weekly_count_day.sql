-- The day of the week each site does its full count (0 = Sunday ... 6 = Saturday).
-- Empty means the site has no weekly full count. An admin sets it on the Manage screen.
alter table public.location
  add column weekly_count_dow smallint check (weekly_count_dow between 0 and 6);
