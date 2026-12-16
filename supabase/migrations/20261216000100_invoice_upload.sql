-- Several invoices uploaded at once wait here while they are read, one after another, by the
-- server. The person can close the page. Each one becomes a normal invoice when it has been read;
-- the file then moves to that invoice and is cleared from here.
create table public.invoice_upload (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  created_at timestamptz not null default now(),
  -- The invoice is made as this person, so their role is checked again at that moment.
  created_by uuid not null default auth.uid(),
  file_name text not null check (char_length(file_name) between 1 and 200),
  content_type text not null,
  bytes bytea,
  status text not null default 'waiting' check (status in ('waiting', 'reading', 'done', 'failed')),
  attempts integer not null default 0,
  not_before timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  note text,
  invoice_id uuid,
  foreign key (location_id, invoice_id) references public.invoice (location_id, id)
);
create index invoice_upload_location_idx on public.invoice_upload (location_id, created_at);
create index invoice_upload_queue_idx on public.invoice_upload (not_before, created_at) where status in ('waiting', 'reading');

alter table public.invoice_upload enable row level security;
grant select, insert, update, delete on public.invoice_upload to authenticated;
create policy invoice_upload_read on public.invoice_upload for select to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
create policy invoice_upload_insert on public.invoice_upload for insert to authenticated
  with check (created_by = (select auth.uid()) and app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
create policy invoice_upload_update on public.invoice_upload for update to authenticated
  using (created_by = (select auth.uid()) and app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]))
  with check (created_by = (select auth.uid()) and app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
create policy invoice_upload_delete on public.invoice_upload for delete to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
