-- Demo locations hold made-up data for showing the app to people. They are kept apart from the
-- real locations: left out of the corp view and the front door unless demo mode is on.
alter table public.location add column is_demo boolean not null default false;
