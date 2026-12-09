-- Invoices: what the review screen needs, plus the rules that must hold whoever posts.
-- Also lets a manager type in a day's sales until the Toast import exists.

-- What the reader saw on the invoice, kept so a person can check the supplier match.
alter table public.invoice add column supplier_name_read text;
alter table public.invoice add column needs_approval boolean not null default true;
-- A person looked at a "same date and total" warning and said it is a different invoice.
alter table public.invoice add column duplicate_ok boolean not null default false;

-- Result of the checks on each line.
alter table public.invoice_line add column pack_read text;
alter table public.invoice_line add column review_reason text;
alter table public.invoice_line add column price_change_pct numeric(8, 2);
alter table public.invoice_line add column three_way text;
alter table public.invoice_line add column credit_qty numeric(14, 4);
alter table public.invoice_line add column credit_amount numeric(12, 2);

-- The original PDF or photo. Kept in the database for now (moves to Supabase Storage on the switch).
create table public.invoice_file (
  invoice_id uuid primary key,
  location_id uuid not null references public.location (id),
  file_name text,
  content_type text not null,
  bytes bytea not null,
  created_at timestamptz not null default now(),
  foreign key (location_id, invoice_id) references public.invoice (location_id, id) on delete cascade
);

-- A person's fix for a line that could not be matched, reused next time (step 6).
create table public.invoice_line_mapping (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  supplier_id uuid not null,
  match_key text not null,
  supplier_item_id uuid not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (location_id, supplier_id, match_key),
  foreign key (location_id, supplier_id) references public.supplier (location_id, id),
  foreign key (location_id, supplier_item_id) references public.supplier_item (location_id, id) on delete cascade
);

alter table public.invoice_file enable row level security;
alter table public.invoice_line_mapping enable row level security;
grant select, insert, update, delete on public.invoice_file, public.invoice_line_mapping to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['invoice_file', 'invoice_line_mapping'] loop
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
    execute format(
      'create policy %I on public.%I for delete to authenticated
         using (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))', t || '_delete', t);
  end loop;
end;
$$;

create trigger invoice_line_mapping_change_log
  after insert or update or delete on public.invoice_line_mapping
  for each row execute function app.log_change();

-- ---------------------------------------------------------------------------
-- Posting rules
-- ---------------------------------------------------------------------------
-- * A posted invoice is a record: it and its lines cannot be changed afterwards.
-- * If the invoice needs approval (set by the checks), only a manager or admin can post it.
-- * Posting raises a price-jump alert for every flagged line; holding raises a held alert.
create function app.guard_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' and old.status = 'posted' then
    raise exception 'This invoice is posted and cannot be changed.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if new.status = 'posted' then
    if tg_op = 'INSERT' or old.status <> 'ready' then
      raise exception 'Only an invoice that has passed its checks can be posted.' using errcode = 'P0001';
    end if;
    if new.needs_approval
       and not app.has_role(new.location_id, '{manager,admin}'::public.app_role[]) then
      raise exception 'Only a manager or admin can approve this invoice.' using errcode = 'P0001';
    end if;
    new.posted_at := now();
    new.approved_by := (select auth.uid());
  end if;
  return new;
end;
$$;

create trigger invoice_guard
  before insert or update or delete on public.invoice
  for each row execute function app.guard_invoice();

create function app.guard_invoice_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_status public.invoice_status;
begin
  select status into parent_status from public.invoice
   where id = coalesce(new.invoice_id, old.invoice_id);
  if parent_status = 'posted' then
    raise exception 'This invoice is posted and cannot be changed.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger invoice_line_guard
  before insert or update or delete on public.invoice_line
  for each row execute function app.guard_invoice_line();

create function app.on_invoice_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'posted' and (tg_op = 'INSERT' or old.status <> 'posted') then
    insert into public.alert (location_id, type, payload)
    select il.location_id, 'price_jump',
           jsonb_build_object('invoice_id', new.id, 'supplier_item_id', il.supplier_item_id,
                              'description', il.raw_description, 'change_pct', il.price_change_pct)
      from public.invoice_line il
     where il.invoice_id = new.id and il.price_flagged;
  elsif new.status = 'held' and (tg_op = 'INSERT' or old.status <> 'held') then
    insert into public.alert (location_id, type, payload)
    values (new.location_id, 'invoice_held',
            jsonb_build_object('invoice_id', new.id, 'reason', new.hold_reason));
  end if;
  return null;
end;
$$;

create trigger invoice_status_alerts
  after insert or update on public.invoice
  for each row execute function app.on_invoice_status();

-- ---------------------------------------------------------------------------
-- Sales typed in by hand (until the nightly Toast import exists)
-- ---------------------------------------------------------------------------
create policy sales_day_insert on public.sales_day for insert to authenticated
  with check (app.has_role(location_id, '{manager,admin}'::public.app_role[]));
create policy sales_day_update on public.sales_day for update to authenticated
  using (app.has_role(location_id, '{manager,admin}'::public.app_role[]))
  with check (app.has_role(location_id, '{manager,admin}'::public.app_role[]));
create policy sales_day_item_insert on public.sales_day_item for insert to authenticated
  with check (app.has_role(location_id, '{manager,admin}'::public.app_role[]));
create policy sales_day_item_update on public.sales_day_item for update to authenticated
  using (app.has_role(location_id, '{manager,admin}'::public.app_role[]))
  with check (app.has_role(location_id, '{manager,admin}'::public.app_role[]));
create policy sales_day_item_delete on public.sales_day_item for delete to authenticated
  using (app.has_role(location_id, '{manager,admin}'::public.app_role[]));

-- What the dish sells for, so each recipe shows its own food cost %.
alter table public.recipe add column menu_price numeric(10, 2) check (menu_price is null or menu_price >= 0);
