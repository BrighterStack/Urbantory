-- Fixes from the December review of stock, receiving and credits.
--
-- 1. A delivery can only be received once: one submitted receipt per order, and a one-time id
--    from the phone so a double tap on a delivery with no order is stored once.
-- 2. A refused line keeps how many were refused, and its credit is priced properly when the
--    product is priced per lb.
-- 3. Receiving less than was ordered raises the shortage alert even if nobody picked "Short".
-- 4. Stock on hand: an item skipped on a count sheet keeps its last counted amount for that area
--    (it used to fall out of the count), and an item kept in two areas no longer has deliveries
--    added twice.

alter table public.receipt add column client_id uuid unique;
alter table public.receipt_line add column qty_refused numeric(14, 4) check (qty_refused is null or qty_refused >= 0);

create unique index receipt_one_per_order on public.receipt (purchase_order_id)
  where status = 'submitted' and purchase_order_id is not null;

create or replace function app.on_receipt_submitted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  short_lines integer;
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

  return null;
end;
$$;

create or replace function app.raise_due_alerts(p_location uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date;
  added integer := 0;
  n integer;
begin
  -- Only for people at this site (server-side jobs, which have no user, are trusted).
  if (select auth.uid()) is not null and not app.is_member(p_location) then
    return 0;
  end if;
  select (now() at time zone l.timezone)::date into today from public.location l where l.id = p_location;
  if today is null then
    return 0;
  end if;

  -- 1. Order not received on its delivery day.
  update public.alert a set resolved_at = now()
   where a.location_id = p_location and a.type = 'order_not_received' and a.resolved_at is null
     and not exists (select 1 from public.purchase_order po
                      where po.id::text = a.payload ->> 'order_id' and po.status in ('approved', 'sent'));
  insert into public.alert (location_id, type, payload)
  select po.location_id, 'order_not_received',
         jsonb_build_object('order_id', po.id, 'supplier_name', sp.name, 'due', to_char(po.expected_delivery_date, 'Dy Mon FMDD'))
    from public.purchase_order po join public.supplier sp on sp.id = po.supplier_id
   where po.location_id = p_location and po.status in ('approved', 'sent') and po.expected_delivery_date < today
     and not exists (select 1 from public.alert a where a.location_id = p_location and a.type = 'order_not_received'
                        and a.payload ->> 'order_id' = po.id::text);
  get diagnostics n = row_count; added := added + n;

  -- 2. A delivery received more than 2 days ago with no invoice against it.
  update public.alert a set resolved_at = now()
   where a.location_id = p_location and a.type = 'receipt_missing_invoice' and a.resolved_at is null
     and exists (select 1 from public.invoice i
                  where i.receipt_id::text = a.payload ->> 'receipt_id' and i.status <> 'rejected');
  insert into public.alert (location_id, type, payload)
  select r.location_id, 'receipt_missing_invoice',
         jsonb_build_object('receipt_id', r.id, 'supplier_name', sp.name,
                            'received', to_char(r.received_at at time zone l.timezone, 'Dy Mon FMDD'))
    from public.receipt r join public.supplier sp on sp.id = r.supplier_id join public.location l on l.id = r.location_id
   where r.location_id = p_location and r.status = 'submitted' and r.received_at < now() - interval '2 days'
     and not exists (select 1 from public.invoice i where i.receipt_id = r.id and i.status <> 'rejected')
     and not exists (select 1 from public.alert a where a.location_id = p_location and a.type = 'receipt_missing_invoice'
                        and a.payload ->> 'receipt_id' = r.id::text);
  get diagnostics n = row_count; added := added + n;

  -- 3. An area that holds items was not counted yesterday. Only once the site has started counting,
  --    so a site that is still being set up is not flooded.
  insert into public.alert (location_id, type, payload)
  select a.location_id, 'missed_count',
         jsonb_build_object('area_id', a.id, 'area_name', a.name, 'date', to_char(today - 1, 'YYYY-MM-DD'),
                            'day', to_char(today - 1, 'Dy Mon FMDD'))
    from public.storage_area a
   where a.location_id = p_location and a.active
     and exists (select 1 from public.item_storage s join public.item i on i.id = s.item_id and i.active where s.storage_area_id = a.id)
     and exists (select 1 from public.stock_count c where c.location_id = p_location and c.status in ('submitted', 'locked')
                    and c.count_date < today - 1)
     and not exists (select 1 from public.stock_count c where c.storage_area_id = a.id and c.status in ('submitted', 'locked')
                        and c.count_date >= today - 1)
     and not exists (select 1 from public.alert x where x.location_id = p_location and x.type = 'missed_count'
                        and x.payload ->> 'area_id' = a.id::text and x.payload ->> 'date' = to_char(today - 1, 'YYYY-MM-DD'));
  get diagnostics n = row_count; added := added + n;
  -- A missed count closes when the area is counted again.
  update public.alert x set resolved_at = now()
   where x.location_id = p_location and x.type = 'missed_count' and x.resolved_at is null
     and exists (select 1 from public.stock_count c where c.storage_area_id::text = x.payload ->> 'area_id'
                    and c.status in ('submitted', 'locked') and c.submitted_at > x.created_at);

  -- 4. An item that has been counted and is now below its minimum (or below par, if no minimum is set).
  --    On hand = latest count of each area + what was received since (same sum the screens use).
  create temporary table if not exists pg_temp.due_stock (item_id uuid, name text, on_hand numeric, floor numeric) on commit drop;
  truncate pg_temp.due_stock;
  insert into pg_temp.due_stock
  with area_line as (
    select distinct on (l.item_id, l.storage_area_id) l.item_id, l.qty_base, c.submitted_at
      from public.stock_count_line l
      join public.stock_count c on c.id = l.stock_count_id
      join public.item_storage s on s.item_id = l.item_id and s.storage_area_id = l.storage_area_id
     where c.location_id = p_location and c.status in ('submitted', 'locked') and c.storage_area_id is not null
     order by l.item_id, l.storage_area_id, c.submitted_at desc
  ),
  counted as (
    select item_id, sum(qty_base) as qty, max(submitted_at) as since from area_line group by item_id
  ),
  received as (
    select si.item_id,
           sum(case when si.priced_by = 'weight' and rl.actual_weight_lb is not null then rl.actual_weight_lb
                    else rl.qty_received * si.units_per_pack end) as qty
      from public.receipt_line rl
      join public.receipt r on r.id = rl.receipt_id and r.status = 'submitted'
      join public.supplier_item si on si.id = rl.supplier_item_id
      join counted c on c.item_id = si.item_id
     where rl.location_id = p_location and rl.problem is distinct from 'refused' and r.received_at > c.since
     group by si.item_id
  )
  select i.id, i.name, c.qty + coalesce(r.qty, 0), coalesce(i.min, i.par)
    from public.item i join counted c on c.item_id = i.id left join received r on r.item_id = i.id
   where i.location_id = p_location and i.active and coalesce(i.min, i.par) is not null;

  update public.alert a set resolved_at = now()
   where a.location_id = p_location and a.type = 'below_par' and a.resolved_at is null
     and not exists (select 1 from pg_temp.due_stock s where s.item_id::text = a.payload ->> 'item_id' and s.on_hand < s.floor);
  insert into public.alert (location_id, type, payload)
  select p_location, 'below_par',
         jsonb_build_object('item_id', s.item_id, 'item_name', s.name, 'on_hand', round(s.on_hand, 2), 'minimum', round(s.floor, 2))
    from pg_temp.due_stock s
   where s.on_hand < s.floor
     -- Not while one is open, and not again within a day of someone marking it dealt with.
     and not exists (select 1 from public.alert a where a.location_id = p_location and a.type = 'below_par'
                        and a.payload ->> 'item_id' = s.item_id::text
                        and (a.resolved_at is null or a.resolved_at > now() - interval '1 day'));
  get diagnostics n = row_count; added := added + n;

  return added;
end;
$$;
