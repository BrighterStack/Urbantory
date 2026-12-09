-- First site: Bun Burger Kitchen, Lakewood NJ, with its first admin.
--
-- The entity name is a stand-in until the exact legal name is known. Both names can be changed
-- later: an admin of the site may edit the location and its entity (policy below).

-- Admins of a site can correct the name of the entity that owns it.
create policy entity_update on public.entity for update to authenticated
  using (exists (
    select 1 from public.location l
    where l.entity_id = entity.id and app.has_role(l.id, '{admin}'::public.app_role[])))
  with check (exists (
    select 1 from public.location l
    where l.entity_id = entity.id and app.has_role(l.id, '{admin}'::public.app_role[])));

with new_entity as (
  insert into public.entity (name) values ('Bun Burger Kitchen') returning id
),
new_location as (
  insert into public.location (entity_id, name, timezone)
  select id, 'Bun Burger Kitchen', 'America/New_York' from new_entity
  returning id
)
-- The first admin, by BUN OS account id. Further roles are handed out by this admin in the app.
insert into public.user_role (location_id, user_id, role)
select id, '119f75ed-bef6-4e84-9a70-a0bfc621081d', 'admin' from new_location;
