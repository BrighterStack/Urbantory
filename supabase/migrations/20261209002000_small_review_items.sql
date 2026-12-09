-- Smaller items from the December review.
--
-- 1. Cold food accepted above 41F raises a "warm delivery" alert.
-- 2. Counters and receivers can no longer read invoices, invoice lines or credits (money).
--    Buyers, managers and admins still can.
-- 3. A waste log: what was thrown away, how much and why.

create or replace function app.on_receipt_submitted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  short_lines integer;
  warm record;
begin
  if new.status <> 'submitted' or (tg_op = 'UPDATE' and old.status = 'submitted') then
    return null;
  end if;

  if new.purchase_order_id is not null then
    update public.purchase_order
       set status = 'received'
     where id = new.purchase_order_id and status in ('approved', 'sent');
  end if;

  -- unit_price is per pack, or per lb for products priced by weight (then a pack is units_per_pack lb).
  insert into public.credit (location_id, supplier_id, receipt_line_id, reason, qty, amount, created_by)
  select rl.location_id, new.supplier_id, rl.id, 'refused', x.qty,
         round(x.qty * coalesce(rl.unit_price, 0) * case when si.priced_by = 'weight' then si.units_per_pack else 1 end, 2),
         (select auth.uid())
    from public.receipt_line rl
    join public.supplier_item si on si.id = rl.supplier_item_id
    cross join lateral (select coalesce(rl.qty_refused, rl.qty_ordered, rl.qty_received) as qty) x
   where rl.receipt_id = new.id and rl.problem = 'refused';

  select count(*) into short_lines
    from public.receipt_line rl
   where rl.receipt_id = new.id
     and (rl.problem = 'short'
          or (rl.problem is distinct from 'refused' and rl.qty_ordered is not null and rl.qty_received < rl.qty_ordered));
  if short_lines > 0 then
    insert into public.alert (location_id, type, payload)
    values (new.location_id, 'shortage',
            jsonb_build_object('receipt_id', new.id, 'supplier_id', new.supplier_id, 'short_lines', short_lines));
  end if;

  -- Cold food must arrive at 41F or below. Anything accepted warmer raises an alert for the manager.
  select count(*) as n, max(rl.temperature_f) as warmest into warm
    from public.receipt_line rl
   where rl.receipt_id = new.id and rl.problem is distinct from 'refused' and rl.temperature_f > 41;
  if warm.n > 0 then
    insert into public.alert (location_id, type, payload)
    values (new.location_id, 'warm_delivery',
            jsonb_build_object('receipt_id', new.id, 'supplier_id', new.supplier_id, 'warm_lines', warm.n, 'warmest_f', warm.warmest));
  end if;

  return null;
end;
$$;

drop policy if exists invoice_read on public.invoice;
create policy invoice_read on public.invoice for select to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
drop policy if exists invoice_line_read on public.invoice_line;
create policy invoice_line_read on public.invoice_line for select to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
drop policy if exists credit_read on public.credit;
create policy credit_read on public.credit for select to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));

create table public.waste_log (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  item_id uuid not null,
  qty_base numeric(14, 4) not null check (qty_base > 0),
  reason text not null check (reason in ('spoiled', 'expired', 'dropped', 'prep_mistake', 'overproduction', 'staff_meal', 'other')),
  note text,
  logged_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (location_id, item_id) references public.item (location_id, id)
);
create index waste_log_location_idx on public.waste_log (location_id, created_at desc);

alter table public.waste_log enable row level security;
grant select, insert on public.waste_log to authenticated;
create policy waste_log_read on public.waste_log for select to authenticated
  using (app.is_member(location_id));
create policy waste_log_insert on public.waste_log for insert to authenticated
  with check (logged_by = (select auth.uid()) and app.is_member(location_id));
