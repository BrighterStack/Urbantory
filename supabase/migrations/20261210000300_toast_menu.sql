-- Menu items, modifiers and their prices, pulled from Toast for each site.

-- Which Toast restaurant a site is (Toast's own id for it), and where the last pull stands.
alter table public.location add column toast_restaurant_guid uuid;
alter table public.location add column toast_menu_updated text;      -- Toast's "last updated" stamp of the menu we hold
alter table public.location add column toast_synced_at timestamptz;  -- when we last asked Toast
create unique index location_toast_restaurant_idx on public.location (toast_restaurant_guid)
  where toast_restaurant_guid is not null;

-- One row per thing on the Toast menu: a menu item, or a modifier option (Bun's menu is modifier-heavy).
create table public.toast_menu_item (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  kind public.toast_link_kind not null,
  toast_guid text not null,
  name text not null,
  group_name text,                 -- "Menu › Group" for an item, the modifier group for a modifier
  price numeric(10, 2),            -- empty when Toast works the price out another way (by size, by time, set at the till)
  pricing_strategy text,
  active boolean not null default true,   -- false once it is no longer on the published menu
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (location_id, id),
  unique (location_id, kind, toast_guid)
);
alter table public.toast_menu_item enable row level security;
-- Everyone at the site can see the menu. Only the server writes it (it comes from Toast, not from people).
create policy toast_menu_item_read on public.toast_menu_item for select to authenticated
  using (app.is_member(location_id));
grant select on public.toast_menu_item to authenticated;

create trigger toast_menu_item_change_log
  after insert or update or delete on public.toast_menu_item
  for each row execute function app.log_change();
