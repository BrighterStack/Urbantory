-- Let an admin give someone a role by email, before that person has ever signed in.
--
-- A row with an email and no user_id is a pending grant. It gives no access (the security rules
-- match on user_id only). When the person signs in with that email, and BUN OS confirms the email
-- really is theirs, the app server fills in user_id and the role becomes live.

alter table public.user_role add column email text;
alter table public.user_role add column granted_by uuid;
alter table public.user_role alter column user_id drop not null;
alter table public.user_role
  add constraint user_role_who check (user_id is not null or email is not null),
  add constraint user_role_email_lower check (email is null or email = lower(btrim(email)));

create unique index user_role_pending_idx
  on public.user_role (email, location_id, role)
  where user_id is null;
create index user_role_email_idx on public.user_role (email);

-- A site must always keep at least one admin who can actually sign in.
create function app.guard_last_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'admin' and old.user_id is not null and (
       tg_op = 'DELETE'
       or new.role <> 'admin'
       or new.location_id <> old.location_id
       or new.user_id is distinct from old.user_id
     )
     and not exists (
       select 1 from public.user_role ur
       where ur.location_id = old.location_id and ur.role = 'admin'
         and ur.user_id is not null and ur.id <> old.id
     ) then
    raise exception 'A site must keep at least one admin.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger user_role_last_admin
  before update or delete on public.user_role
  for each row execute function app.guard_last_admin();
