-- How many days after an order a supplier delivers (0 = same day). With the order days and cutoff
-- this tells the order screen when the next deliveries land, and so how long an order must last.
alter table public.supplier add column lead_days smallint not null default 1 check (lead_days between 0 and 14);
