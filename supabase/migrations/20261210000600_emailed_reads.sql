-- The record of each paid read (for the daily cap) insisted on a signed-in person. Invoices that
-- arrive by email are read by the server's mail job, with nobody signed in, so every emailed
-- attachment failed before it was read. The person is now optional; a signed-in person can still
-- only record a read as themselves (the rule on inserts is unchanged).
alter table public.ai_read alter column user_id drop not null;
