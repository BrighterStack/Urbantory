-- Price checks: a message to a supplier asking them to confirm their prices for what we buy.
-- By default once a month (per location), with each supplier able to have its own rhythm.
-- The supplier answers on a link (no sign-in, like an order link). Their answer changes nothing
-- by itself: a buyer looks at it and applies it.

alter table public.location
  add column price_check_days smallint not null default 30 check (price_check_days between 0 and 365);
comment on column public.location.price_check_days is 'How often suppliers are asked to confirm prices, in days. 0 = never.';

alter table public.supplier
  add column price_check_days smallint check (price_check_days between 0 and 365);
comment on column public.supplier.price_check_days is 'This supplier''s own rhythm. Null = the location''s. 0 = never ask.';

create table public.price_check (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  supplier_id uuid not null,
  token uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid,                      -- null = started by the clock
  sent_via text check (sent_via in ('email', 'own_app')),
  sent_at timestamptz,
  opened_at timestamptz,
  answered_at timestamptz,
  no_change boolean,
  note text check (char_length(note) <= 500),
  -- Set when a buyer has dealt with the answer (applied the new prices, or set it aside).
  closed_at timestamptz,
  closed_by uuid,
  applied boolean,
  unique (location_id, id),
  foreign key (location_id, supplier_id) references public.supplier (location_id, id)
);
create index price_check_supplier_idx on public.price_check (supplier_id, created_at desc);

create table public.price_check_line (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  price_check_id uuid not null,
  supplier_item_id uuid not null,
  current_price numeric(12, 4),         -- what we had when we asked
  new_price numeric(12, 4) check (new_price > 0 and new_price < 100000),
  unique (price_check_id, supplier_item_id),
  foreign key (location_id, price_check_id) references public.price_check (location_id, id) on delete cascade,
  foreign key (location_id, supplier_item_id) references public.supplier_item (location_id, id)
);

alter table public.price_check enable row level security;
alter table public.price_check_line enable row level security;
grant select, insert, update on public.price_check, public.price_check_line to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['price_check', 'price_check_line'] loop
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))', t || '_read', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated
         with check (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))', t || '_insert', t);
    execute format(
      'create policy %I on public.%I for update to authenticated
         using (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))
         with check (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))', t || '_update', t);
  end loop;
end;
$$;
