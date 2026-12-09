-- Receiving rules, enforced in the database so they hold whoever submits the receipt.
--
-- When a receipt is submitted:
--   * its order closes (receiving is what closes an order);
--   * every refused line becomes a credit immediately;
--   * a shortage raises an alert for the buyer.
-- A receiver cannot change orders or create credits directly; these happen on their behalf here.
-- A submitted receipt can no longer be edited.

create function app.on_receipt_submitted()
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

  insert into public.credit (location_id, supplier_id, receipt_line_id, reason, qty, amount, created_by)
  select rl.location_id, new.supplier_id, rl.id, 'refused',
         coalesce(rl.qty_ordered, rl.qty_received),
         round(coalesce(rl.qty_ordered, rl.qty_received) * coalesce(rl.unit_price, 0), 2),
         (select auth.uid())
    from public.receipt_line rl
   where rl.receipt_id = new.id and rl.problem = 'refused';

  select count(*) into short_lines
    from public.receipt_line rl
   where rl.receipt_id = new.id and rl.problem = 'short';
  if short_lines > 0 then
    insert into public.alert (location_id, type, payload)
    values (new.location_id, 'shortage',
            jsonb_build_object('receipt_id', new.id, 'supplier_id', new.supplier_id, 'short_lines', short_lines));
  end if;

  return null;
end;
$$;

create trigger receipt_submitted
  after insert or update on public.receipt
  for each row execute function app.on_receipt_submitted();

create function app.guard_receipt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'submitted' then
    raise exception 'This delivery has already been submitted and cannot be changed.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger receipt_guard
  before update or delete on public.receipt
  for each row execute function app.guard_receipt();

create function app.guard_receipt_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_id uuid := case when tg_op = 'DELETE' then old.receipt_id else new.receipt_id end;
  parent_status public.receipt_status;
begin
  select status into parent_status from public.receipt where id = parent_id;
  if parent_status = 'submitted' then
    raise exception 'This delivery has already been submitted and cannot be changed.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger receipt_line_guard
  before insert or update or delete on public.receipt_line
  for each row execute function app.guard_receipt_line();
