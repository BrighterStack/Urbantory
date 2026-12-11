-- Target margins: what a dish should keep after its plate cost. A site has a default (percent of
-- the menu price); a dish can have its own, as a percent or as dollars per dish. The app suggests
-- a price from the target and raises an alert when rising costs push a dish below it.
alter table public.location add column target_margin_pct numeric(5, 2)
  check (target_margin_pct is null or (target_margin_pct > 0 and target_margin_pct < 100));

alter table public.recipe
  add column target_margin_type text check (target_margin_type in ('pct', 'amount')),
  add column target_margin_value numeric(10, 2) check (target_margin_value > 0),
  add constraint recipe_target_margin_whole check ((target_margin_type is null) = (target_margin_value is null)),
  add constraint recipe_target_margin_pct check (target_margin_type is distinct from 'pct' or target_margin_value < 100);

-- The app works out which dishes are below target (plate cost needs the recipe tree) and hands
-- the list here. Each dish is alerted once; the alert closes itself when the dish is back on target.
-- A dish alerted in the last 7 days is not alerted again, so closing one by hand is respected.
create function app.sync_margin_alerts(p_location uuid, p_below jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  added integer := 0;
begin
  if (select auth.uid()) is not null and not app.has_role(p_location, '{buyer,manager,admin}'::public.app_role[]) then
    return 0;
  end if;
  if jsonb_typeof(p_below) is distinct from 'array' or jsonb_array_length(p_below) > 500 then
    return 0;
  end if;

  update public.alert a set resolved_at = now()
   where a.location_id = p_location and a.type = 'margin_below_target' and a.resolved_at is null
     and not exists (select 1 from jsonb_array_elements(p_below) e where e ->> 'recipe_id' = a.payload ->> 'recipe_id');

  insert into public.alert (location_id, type, payload)
  select p_location, 'margin_below_target', e
    from jsonb_array_elements(p_below) e
    join public.recipe r on r.location_id = p_location and r.id::text = e ->> 'recipe_id'
   where not exists (select 1 from public.alert a
                      where a.location_id = p_location and a.type = 'margin_below_target'
                        and a.payload ->> 'recipe_id' = e ->> 'recipe_id'
                        and (a.resolved_at is null or a.created_at > now() - interval '7 days'));
  get diagnostics added = row_count;
  return added;
end;
$$;

revoke all on function app.sync_margin_alerts(uuid, jsonb) from public;
grant execute on function app.sync_margin_alerts(uuid, jsonb) to authenticated;
