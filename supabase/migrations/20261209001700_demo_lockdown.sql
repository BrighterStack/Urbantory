-- Demo locations are shared and everyone in them is an admin, so two things are closed off for
-- signed-in people (the server's own demo set-up is not affected):
--   * nobody can add, change or remove people in a demo location;
--   * nobody can turn a real location into a demo one (or back), or move a location to another company.

create function app.guard_demo_people()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  loc uuid := case when tg_op = 'DELETE' then old.location_id else new.location_id end;
begin
  if (select auth.uid()) is not null
     and exists (select 1 from public.location l where l.id = loc and l.is_demo) then
    raise exception 'People cannot be added or removed in a demo location.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger user_role_demo_guard
  before insert or update or delete on public.user_role
  for each row execute function app.guard_demo_people();

create function app.guard_location_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null
     and (new.is_demo is distinct from old.is_demo or new.entity_id is distinct from old.entity_id) then
    raise exception 'That part of a location cannot be changed here.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger location_fields_guard
  before update on public.location
  for each row execute function app.guard_location_fields();
