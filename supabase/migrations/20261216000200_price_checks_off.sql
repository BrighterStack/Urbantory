-- Automatic price-check emails are off until an admin turns them on for a location (Manage).
-- Otherwise loading the catalog would email every supplier within a day.
-- A check can still be sent by hand from a supplier's page.
alter table public.location alter column price_check_days set default 0;
update public.location set price_check_days = 0 where not is_demo;
