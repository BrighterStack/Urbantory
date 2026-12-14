-- People who signed in but have no role anywhere yet, so an admin can add them from a list
-- instead of typing their email.
--
-- This table has no location: the person has not been given one yet. Security rules are on and
-- there is no rule letting anyone in. The server writes a row when a signed-in person with a
-- confirmed email lands on the "no access yet" page; admins read and act on it only through the
-- functions below, which check they are an admin of a real (not demo) location.
create table public.waiting_person (
  user_id uuid primary key,
  email text not null check (email = lower(btrim(email)) and length(email) <= 254),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  dismissed_at timestamptz,
  dismissed_by uuid
);
create index waiting_person_seen_idx on public.waiting_person (last_seen desc);
alter table public.waiting_person enable row level security;
revoke all on public.waiting_person from anon, authenticated;

-- True when the signed-in person is an admin of the given real location.
create function app.can_add_people(p_location uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.has_role(p_location, '{admin}'::public.app_role[])
     and exists (select 1 from public.location l where l.id = p_location and l.active and not l.is_demo);
$$;
revoke all on function app.can_add_people(uuid) from public;
grant execute on function app.can_add_people(uuid) to authenticated;

-- The newest people still waiting: not hidden, and holding no role (live or waiting) at any real location.
create function app.list_waiting_people(p_location uuid)
returns table (user_id uuid, email text, first_seen timestamptz, last_seen timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select w.user_id, w.email, w.first_seen, w.last_seen
  from public.waiting_person w
  where app.can_add_people(p_location)
    and w.dismissed_at is null
    and not exists (
      select 1 from public.user_role ur
      join public.location l on l.id = ur.location_id
      where not l.is_demo and (ur.user_id = w.user_id or ur.email = w.email))
  order by w.last_seen desc
  limit 50;
$$;
revoke all on function app.list_waiting_people(uuid) from public;
grant execute on function app.list_waiting_people(uuid) to authenticated;

-- Give a waiting person a role at this location. Live at once: we already know who they are.
create function app.add_waiting_person(p_location uuid, p_user uuid, p_role public.app_role)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  if not app.can_add_people(p_location) then
    raise exception 'Only an admin of this site can do that.' using errcode = '42501';
  end if;
  select w.email into v_email from public.waiting_person w where w.user_id = p_user and w.dismissed_at is null;
  if v_email is null then
    return false;
  end if;
  insert into public.user_role (location_id, user_id, email, role, granted_by)
  select p_location, p_user, v_email, p_role, (select auth.uid())
  where not exists (
    select 1 from public.user_role x
    where x.location_id = p_location and x.user_id = p_user and x.role = p_role);
  return true;
end;
$$;
revoke all on function app.add_waiting_person(uuid, uuid, public.app_role) from public;
grant execute on function app.add_waiting_person(uuid, uuid, public.app_role) to authenticated;

-- Hide someone from the list (a stranger, a mistake). They can still be added by email later.
create function app.dismiss_waiting_person(p_location uuid, p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.can_add_people(p_location) then
    raise exception 'Only an admin of this site can do that.' using errcode = '42501';
  end if;
  update public.waiting_person set dismissed_at = now(), dismissed_by = (select auth.uid())
  where user_id = p_user and dismissed_at is null;
  return found;
end;
$$;
revoke all on function app.dismiss_waiting_person(uuid, uuid) from public;
grant execute on function app.dismiss_waiting_person(uuid, uuid) to authenticated;
