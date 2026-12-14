-- Import wizard: a catalog brought in from another system is first held here, where a person
-- checks it step by step and fills in what is missing. Nothing in these tables is part of the
-- catalog: items, suppliers and prices are only written when the person finishes the wizard.

create table public.catalog_import (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  created_at timestamptz not null default now(),
  created_by uuid not null default auth.uid(),
  source text not null check (source in ('marketman', 'spreadsheet')),
  status text not null default 'draft' check (status in ('draft', 'done', 'discarded')),
  -- Which steps the person has looked at and saved, e.g. {"suppliers": true}.
  progress jsonb not null default '{}',
  finished_at timestamptz,
  summary jsonb,
  unique (location_id, id)
);
create index catalog_import_location_idx on public.catalog_import (location_id, created_at desc);

create table public.catalog_import_row (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  import_id uuid not null,
  kind text not null check (kind in ('supplier', 'area', 'item', 'product')),
  -- The row's name in the file it came from, so rows can point at each other.
  ref text not null check (char_length(ref) <= 200),
  -- Ticked = bring it in.
  include boolean not null default true,
  data jsonb not null,
  unique (import_id, kind, ref),
  foreign key (location_id, import_id) references public.catalog_import (location_id, id) on delete cascade
);
create index catalog_import_row_item_idx on public.catalog_import_row (import_id, (data ->> 'item')) where kind = 'product';

alter table public.catalog_import enable row level security;
alter table public.catalog_import_row enable row level security;
grant select, insert, update on public.catalog_import to authenticated;
grant select, insert, update, delete on public.catalog_import_row to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['catalog_import', 'catalog_import_row'] loop
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))', t || '_read', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated
         with check (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))', t || '_insert', t);
    execute format(
      'create policy %I on public.%I for update to authenticated
         using (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))
         with check (app.has_role(location_id, ''{buyer,manager,admin}''::public.app_role[]))', t || '_update', t);
  end loop;
end;
$$;
create policy catalog_import_row_delete on public.catalog_import_row for delete to authenticated
  using (app.has_role(location_id, '{buyer,manager,admin}'::public.app_role[]));
