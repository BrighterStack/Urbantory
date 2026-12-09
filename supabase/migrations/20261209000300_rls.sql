-- Row-level security on every table, scoped by location and role.
--
-- Reading: anyone with a role at a location can read that location's data
--          (a few tables are narrower; see below).
-- Writing: depends on the role. Server-side jobs use the service role, which skips these rules.
--
-- Who can write what:
--   storage areas, shelves ............ manager, admin
--   items, suppliers, supplier items .. buyer, manager, admin
--   orders, invoices, credits ......... buyer, manager, admin
--   receipts .......................... receiver, buyer, manager, admin
--   counts ............................ counter, manager, admin
--   recipes ........................... manager, admin
--   site settings, roles .............. admin

revoke all on all tables in schema public from anon;
grant usage on schema app to authenticated;
grant execute on function app.has_role(uuid, public.app_role[]) to authenticated;
grant execute on function app.is_member(uuid) to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;

-- Every table gets RLS switched on, including ones with no policies for writing.
do $$
declare
  t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Standard tables: members read, listed roles write.
-- ---------------------------------------------------------------------------
do $$
declare
  spec record;
begin
  for spec in
    select * from (values
      ('storage_area',        '{manager,admin}'),
      ('shelf',               '{manager,admin}'),
      ('item',                '{buyer,manager,admin}'),
      ('item_unit',           '{buyer,manager,admin}'),
      ('item_storage',        '{buyer,manager,admin}'),
      ('supplier',            '{buyer,manager,admin}'),
      ('supplier_item',       '{buyer,manager,admin}'),
      ('purchase_order',      '{buyer,manager,admin}'),
      ('purchase_order_line', '{buyer,manager,admin}'),
      ('receipt',             '{receiver,buyer,manager,admin}'),
      ('receipt_line',        '{receiver,buyer,manager,admin}'),
      ('invoice',             '{buyer,manager,admin}'),
      ('invoice_line',        '{buyer,manager,admin}'),
      ('credit',              '{buyer,manager,admin}'),
      ('stock_count',         '{counter,manager,admin}'),
      ('stock_count_line',    '{counter,manager,admin}'),
      ('recipe',              '{manager,admin}'),
      ('recipe_line',         '{manager,admin}'),
      ('recipe_toast_link',   '{manager,admin}')
    ) as v (tbl, writers)
  loop
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (app.is_member(location_id))',
      spec.tbl || '_read', spec.tbl);
    execute format(
      'create policy %I on public.%I for insert to authenticated
         with check (app.has_role(location_id, %L::public.app_role[]))',
      spec.tbl || '_insert', spec.tbl, spec.writers);
    execute format(
      'create policy %I on public.%I for update to authenticated
         using (app.has_role(location_id, %L::public.app_role[]))
         with check (app.has_role(location_id, %L::public.app_role[]))',
      spec.tbl || '_update', spec.tbl, spec.writers, spec.writers);
    execute format(
      'create policy %I on public.%I for delete to authenticated
         using (app.has_role(location_id, %L::public.app_role[]))',
      spec.tbl || '_delete', spec.tbl, spec.writers);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Special cases
-- ---------------------------------------------------------------------------

-- Entities and locations are created by the server. Admins can change their site's settings.
create policy entity_read on public.entity for select to authenticated
  using (exists (select 1 from public.location l where l.entity_id = entity.id and app.is_member(l.id)));

create policy location_read on public.location for select to authenticated
  using (app.is_member(id));
create policy location_update on public.location for update to authenticated
  using (app.has_role(id, '{admin}'::public.app_role[]))
  with check (app.has_role(id, '{admin}'::public.app_role[]));

-- Roles: you can see your own; managers and admins see everyone at their site; admins assign.
create policy user_role_read on public.user_role for select to authenticated
  using (user_id = (select auth.uid()) or app.has_role(location_id, '{manager,admin}'::public.app_role[]));
create policy user_role_insert on public.user_role for insert to authenticated
  with check (app.has_role(location_id, '{admin}'::public.app_role[]));
create policy user_role_update on public.user_role for update to authenticated
  using (app.has_role(location_id, '{admin}'::public.app_role[]))
  with check (app.has_role(location_id, '{admin}'::public.app_role[]));
create policy user_role_delete on public.user_role for delete to authenticated
  using (app.has_role(location_id, '{admin}'::public.app_role[]));

-- Price history: add only.
create policy price_history_read on public.price_history for select to authenticated
  using (app.is_member(location_id));
create policy price_history_insert on public.price_history for insert to authenticated
  with check (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));

-- Sales come from the nightly Toast import (server). Counters and receivers do not see sales.
create policy sales_day_read on public.sales_day for select to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
create policy sales_day_item_read on public.sales_day_item for select to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));

-- Alerts are raised by the server; buyers and managers can mark them resolved.
create policy alert_read on public.alert for select to authenticated
  using (app.is_member(location_id));
create policy alert_update on public.alert for update to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]))
  with check (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));

-- Change log: managers and admins read; nobody writes directly (the trigger does).
create policy change_log_read on public.change_log for select to authenticated
  using (app.has_role(location_id, '{manager,admin}'::public.app_role[]));
