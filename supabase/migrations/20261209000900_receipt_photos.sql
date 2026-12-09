-- Photos taken at the door: the driver's paperwork, and each problem (short, damaged, refused...).
-- Kept in the database for now, like invoice files; they move to Supabase Storage on the switch.
-- A photo is evidence: it can be added, never changed or removed.
create table public.receipt_photo (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  receipt_id uuid not null,
  receipt_line_id uuid,                -- empty for the paperwork photo
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  bytes bytea not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, receipt_id) references public.receipt (location_id, id) on delete cascade,
  foreign key (location_id, receipt_line_id) references public.receipt_line (location_id, id) on delete cascade
);
create index receipt_photo_receipt_idx on public.receipt_photo (receipt_id);

alter table public.receipt_photo enable row level security;
grant select, insert on public.receipt_photo to authenticated;

create policy receipt_photo_read on public.receipt_photo for select to authenticated
  using (app.is_member(location_id));
create policy receipt_photo_insert on public.receipt_photo for insert to authenticated
  with check (app.has_role(location_id, '{receiver,buyer,manager,admin}'::public.app_role[]));
