-- The security rules asked "is this person a member of this location?" once for every row read.
-- With a real catalog (about 1,400 items) the Items list took around 12 seconds because of it.
-- The rules now work out the person's locations once per query and compare each row to that
-- list. Who can see and change what is exactly the same as before.

-- The locations the signed-in person belongs to.
create function app.member_locations() returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(distinct ur.location_id), '{}'::uuid[])
  from public.user_role ur
  where ur.user_id = (select auth.uid());
$$;

-- The locations where the signed-in person holds one of the given roles.
create function app.role_locations(roles public.app_role[]) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(distinct ur.location_id), '{}'::uuid[])
  from public.user_role ur
  where ur.user_id = (select auth.uid())
    and ur.role = any (roles);
$$;

revoke all on function app.member_locations() from public;
revoke all on function app.role_locations(public.app_role[]) from public;
grant execute on function app.member_locations() to authenticated;
grant execute on function app.role_locations(public.app_role[]) to authenticated;

-- Rewrite every rule that tests the row's own location_id. Rules written another way are left alone.
do $$
declare
  p record;
  new_using text;
  new_check text;
  member constant text := 'app\.is_member\(location_id\)';
  member_to constant text := '(location_id = any ((select app.member_locations())::uuid[]))';
  has_role constant text := 'app\.has_role\(location_id, (''[^'']*''::(?:public\.)?app_role\[\])\)';
  has_role_to constant text := '(location_id = any ((select app.role_locations(\1))::uuid[]))';
begin
  for p in
    select n.nspname as schema_name, c.relname as table_name, pol.polname as policy_name,
           pg_get_expr(pol.polqual, pol.polrelid) as using_expr,
           pg_get_expr(pol.polwithcheck, pol.polrelid) as check_expr
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
  loop
    new_using := regexp_replace(regexp_replace(p.using_expr, member, member_to, 'g'), has_role, has_role_to, 'g');
    new_check := regexp_replace(regexp_replace(p.check_expr, member, member_to, 'g'), has_role, has_role_to, 'g');
    if new_using is distinct from p.using_expr then
      execute format('alter policy %I on %I.%I using (%s)', p.policy_name, p.schema_name, p.table_name, new_using);
    end if;
    if new_check is distinct from p.check_expr then
      execute format('alter policy %I on %I.%I with check (%s)', p.policy_name, p.schema_name, p.table_name, new_check);
    end if;
  end loop;
end;
$$;
