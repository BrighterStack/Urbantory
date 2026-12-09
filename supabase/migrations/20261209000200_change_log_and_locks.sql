-- Change log on everything (who changed what, when), and locked counts that cannot be edited.

-- ---------------------------------------------------------------------------
-- Role helpers. auth.uid() is the signed-in BUN OS account id.
-- ---------------------------------------------------------------------------
create function app.has_role(loc uuid, roles public.app_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_role ur
    where ur.user_id = (select auth.uid())
      and ur.location_id = loc
      and ur.role = any (roles)
  );
$$;

create function app.is_member(loc uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_role ur
    where ur.user_id = (select auth.uid())
      and ur.location_id = loc
  );
$$;

-- ---------------------------------------------------------------------------
-- Change log: one trigger, attached to every table.
-- ---------------------------------------------------------------------------
create function app.log_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_j jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  new_j jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  row_j jsonb := coalesce(new_j, old_j);
begin
  if tg_op = 'UPDATE' and old_j = new_j then
    return null;
  end if;

  insert into public.change_log (location_id, table_name, row_id, action, changed_by, old_row, new_row)
  values (
    case when tg_table_name = 'location' then (row_j ->> 'id')::uuid else (row_j ->> 'location_id')::uuid end,
    tg_table_name,
    (row_j ->> 'id')::uuid,
    lower(tg_op),
    (select auth.uid()),
    old_j,
    new_j
  );
  return null;
end;
$$;

do $$
declare
  t text;
begin
  for t in
    select tablename from pg_tables where schemaname = 'public' and tablename <> 'change_log'
  loop
    execute format(
      'create trigger %I after insert or update or delete on public.%I
         for each row execute function app.log_change()',
      t || '_change_log', t
    );
  end loop;
end;
$$;

-- The log itself is append-only.
create function app.block_change()
returns trigger
language plpgsql
as $$
begin
  raise exception '% rows cannot be changed or deleted', tg_table_name using errcode = 'P0001';
end;
$$;

create trigger change_log_immutable
  before update or delete on public.change_log
  for each row execute function app.block_change();

-- Price history is a record of what was paid: add rows, never rewrite them.
create trigger price_history_immutable
  before update or delete on public.price_history
  for each row execute function app.block_change();

-- ---------------------------------------------------------------------------
-- Locked counts are immutable; a correction is a new count.
-- Locking (month-end sign-off) needs a manager or admin.
-- ---------------------------------------------------------------------------
create function app.guard_stock_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.status = 'locked' then
    raise exception 'This count is locked. Make a new count to correct it.' using errcode = 'P0001';
  end if;

  if tg_op in ('INSERT', 'UPDATE') and new.status = 'locked' then
    -- auth.uid() is null for server-side jobs, which are trusted.
    if (select auth.uid()) is not null
       and not app.has_role(new.location_id, array['manager', 'admin']::public.app_role[]) then
      raise exception 'Only a manager can lock a count.' using errcode = 'P0001';
    end if;
    new.locked_at := coalesce(new.locked_at, now());
    new.locked_by := coalesce(new.locked_by, (select auth.uid()));
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger stock_count_guard
  before insert or update or delete on public.stock_count
  for each row execute function app.guard_stock_count();

create function app.guard_stock_count_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_id uuid := case when tg_op = 'DELETE' then old.stock_count_id else new.stock_count_id end;
  parent_status public.count_status;
begin
  select status into parent_status from public.stock_count where id = parent_id;
  if parent_status = 'locked' then
    raise exception 'This count is locked. Make a new count to correct it.' using errcode = 'P0001';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger stock_count_line_guard
  before insert or update or delete on public.stock_count_line
  for each row execute function app.guard_stock_count_line();
