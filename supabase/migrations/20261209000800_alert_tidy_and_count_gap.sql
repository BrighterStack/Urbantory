-- 1. An "invoice needs fixing" alert closes by itself once the invoice is fixed, posted or rejected,
--    and an invoice never has more than one open at a time.
-- 2. Count check: each counted item is compared with what should be there, and a count that is
--    higher than possible raises a "count does not match" alert.

create or replace function app.on_invoice_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.status <> 'held' or new.hold_reason is distinct from old.hold_reason) then
    update public.alert set resolved_at = now()
     where location_id = new.location_id and type = 'invoice_held' and resolved_at is null
       and payload ->> 'invoice_id' = new.id::text;
  end if;

  if new.status = 'posted' and (tg_op = 'INSERT' or old.status <> 'posted') then
    insert into public.alert (location_id, type, payload)
    select il.location_id, 'price_jump',
           jsonb_build_object('invoice_id', new.id, 'supplier_item_id', il.supplier_item_id,
                              'description', il.raw_description, 'change_pct', il.price_change_pct)
      from public.invoice_line il
     where il.invoice_id = new.id and il.price_flagged;
  elsif new.status = 'held'
        and (tg_op = 'INSERT' or old.status <> 'held' or new.hold_reason is distinct from old.hold_reason) then
    insert into public.alert (location_id, type, payload)
    values (new.location_id, 'invoice_held',
            jsonb_build_object('invoice_id', new.id, 'reason', new.hold_reason));
  end if;
  return null;
end;
$$;

-- Close the leftovers from before this rule existed.
update public.alert a set resolved_at = now()
 where a.type = 'invoice_held' and a.resolved_at is null
   and not exists (select 1 from public.invoice i
                    where i.id::text = a.payload ->> 'invoice_id' and i.status = 'held'
                      and i.hold_reason is not distinct from a.payload ->> 'reason');

-- ---------------------------------------------------------------------------
-- Count check.
-- Expected = the last count of this item + what was received since. Recipes do not feed usage
-- yet, so stock can only have gone DOWN from that figure: a count well above it means a miscount,
-- a wrong unit, or a delivery that was never received in the app.
-- Only checked for items kept in one storage area and not sold by weight, where the sum is exact.
-- ---------------------------------------------------------------------------
create function app.check_count_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  it record;
  prev record;
  received numeric;
begin
  select i.name, i.is_catch_weight,
         (select count(*) from public.item_storage s where s.item_id = i.id) as areas
    into it from public.item i where i.id = new.item_id;
  if it is null or it.is_catch_weight or it.areas <> 1 then
    return new;
  end if;

  select l.qty_base, c.submitted_at into prev
    from public.stock_count_line l
    join public.stock_count c on c.id = l.stock_count_id and c.status in ('submitted', 'locked')
   where l.item_id = new.item_id and l.storage_area_id = new.storage_area_id
     and l.stock_count_id <> new.stock_count_id and c.submitted_at is not null
   order by c.submitted_at desc limit 1;
  if prev is null then
    return new;
  end if;

  select coalesce(sum(rl.qty_received * si.units_per_pack), 0) into received
    from public.receipt_line rl
    join public.receipt r on r.id = rl.receipt_id and r.received_at > prev.submitted_at
    join public.supplier_item si on si.id = rl.supplier_item_id and si.item_id = new.item_id
   where rl.problem is distinct from 'refused';

  new.expected_qty_base := prev.qty_base + received;

  -- More than 10% over, and by at least one whole unit.
  if new.qty_base > new.expected_qty_base * 1.10 and new.qty_base - new.expected_qty_base >= 1 then
    insert into public.alert (location_id, type, payload)
    values (new.location_id, 'count_gap',
            jsonb_build_object('item_id', new.item_id, 'item_name', it.name, 'stock_count_id', new.stock_count_id,
                               'counted', round(new.qty_base, 2), 'expected', round(new.expected_qty_base, 2)));
  end if;
  return new;
end;
$$;

create trigger stock_count_line_check
  before insert on public.stock_count_line
  for each row execute function app.check_count_line();
