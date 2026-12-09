-- A record of each photo or PDF sent to the paid reader, so a location can be capped per day.
create table public.ai_read (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  user_id uuid not null,
  kind text not null check (kind in ('invoice', 'catalog')),
  created_at timestamptz not null default now()
);
create index ai_read_location_idx on public.ai_read (location_id, created_at);

alter table public.ai_read enable row level security;
grant select, insert on public.ai_read to authenticated;
create policy ai_read_read on public.ai_read for select to authenticated
  using (app.is_member(location_id));
create policy ai_read_insert on public.ai_read for insert to authenticated
  with check (user_id = (select auth.uid()) and app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
