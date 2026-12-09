-- Phase 1 schema: every table for the core loop (count, order, receive, invoice, know).
-- Rules that hold everywhere:
--   * Every table carries location_id (entity is the one exception: it sits above locations).
--   * Child rows reference parents with (location_id, id), so a row can never point at
--     another site's data.
--   * Orders, receipts and invoices reference supplier_item, never item directly.
-- Naming: "order" and "count" are awkward SQL words, so those tables are
-- purchase_order and stock_count.

create schema if not exists app;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.cost_group as enum ('food', 'beverage', 'packaging', 'supplies');
create type public.app_role as enum ('counter', 'receiver', 'buyer', 'manager', 'admin');
create type public.order_approval_mode as enum ('none', 'manager');
create type public.invoice_posting_mode as enum ('auto_post_clean', 'approve_all', 'approve_above_amount');
create type public.order_method as enum ('email', 'sms');
create type public.priced_by as enum ('pack', 'weight');
create type public.price_source as enum ('import', 'invoice', 'manual');
create type public.order_status as enum ('draft', 'pending_approval', 'approved', 'sent', 'received', 'cancelled');
create type public.receipt_status as enum ('draft', 'submitted');
create type public.receipt_problem as enum ('short', 'damaged', 'wrong_item', 'substitution', 'refused');
create type public.invoice_status as enum ('received', 'in_review', 'held', 'ready', 'posted', 'duplicate', 'rejected');
create type public.invoice_source as enum ('email', 'upload');
create type public.invoice_line_type as enum ('item', 'fee', 'freight', 'deposit', 'tax', 'discount');
create type public.credit_reason as enum (
  'short', 'damaged', 'wrong_item', 'substitution', 'refused', 'billed_not_received', 'price', 'other'
);
create type public.credit_status as enum ('open', 'requested', 'received', 'void');
create type public.count_type as enum ('daily', 'weekly', 'month_end');
create type public.count_status as enum ('in_progress', 'submitted', 'locked');
create type public.toast_link_kind as enum ('menu_item', 'modifier');
create type public.alert_type as enum (
  'price_jump', 'below_par', 'order_not_received', 'shortage', 'invoice_held',
  'receipt_missing_invoice', 'missed_count', 'count_gap'
);

-- ---------------------------------------------------------------------------
-- Entities, locations, roles
-- ---------------------------------------------------------------------------
create table public.entity (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  legal_name text,
  created_at timestamptz not null default now()
);

create table public.location (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.entity (id),
  name text not null,
  timezone text not null default 'America/New_York',
  -- Per-site settings
  order_approval public.order_approval_mode not null default 'none',
  invoice_posting public.invoice_posting_mode not null default 'approve_all',
  invoice_approval_threshold numeric(12, 2),
  price_jump_pct numeric(6, 2),        -- default price-jump alert threshold; not decided yet
  count_gap_pct numeric(6, 2),         -- count-gap recount threshold; not decided yet
  invoice_inbox_email text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint location_threshold_needed check (
    invoice_posting <> 'approve_above_amount' or invoice_approval_threshold is not null
  )
);

-- user_id is the BUN OS account id. No foreign key: the accounts live in BUN OS.
create table public.user_role (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  user_id uuid not null,
  role public.app_role not null,
  created_at timestamptz not null default now(),
  unique (user_id, location_id, role)
);
create index user_role_location_idx on public.user_role (location_id);

-- ---------------------------------------------------------------------------
-- Storage: location -> storage area -> shelf
-- ---------------------------------------------------------------------------
create table public.storage_area (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  name text not null,
  sort_order integer not null default 0,
  owner_user_id uuid,                  -- who counts this area daily
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (location_id, name)
);

create table public.shelf (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  storage_area_id uuid not null,
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (storage_area_id, name),
  foreign key (location_id, storage_area_id) references public.storage_area (location_id, id)
);

-- ---------------------------------------------------------------------------
-- Items
-- ---------------------------------------------------------------------------
create table public.item (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  name text not null,
  cost_group public.cost_group not null,
  category text,
  par numeric(14, 4),                  -- in the item's base count unit
  min numeric(14, 4),
  is_catch_weight boolean not null default false,
  requires_temperature boolean not null default false,
  price_jump_pct numeric(6, 2),        -- overrides the location default
  -- A new item that nobody has reviewed must not feed plate costs.
  reviewed boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (location_id, name)
);

-- Up to 4 count units per item. Position 1 is the base unit (factor 1).
create table public.item_unit (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  item_id uuid not null,
  position smallint not null check (position between 1 and 4),
  unit text not null,
  to_base_factor numeric(14, 6) not null check (to_base_factor > 0),
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (item_id, position),
  unique (item_id, unit),
  foreign key (location_id, item_id) references public.item (location_id, id) on delete cascade,
  constraint item_unit_base_is_one check (position <> 1 or to_base_factor = 1)
);

-- Where an item lives. An item can be in several areas; sort_order is the walk order.
create table public.item_storage (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  item_id uuid not null,
  storage_area_id uuid not null,
  shelf_id uuid,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (item_id, storage_area_id),
  foreign key (location_id, item_id) references public.item (location_id, id) on delete cascade,
  foreign key (location_id, storage_area_id) references public.storage_area (location_id, id),
  foreign key (location_id, shelf_id) references public.shelf (location_id, id)
);
create index item_storage_area_idx on public.item_storage (storage_area_id, sort_order);

-- ---------------------------------------------------------------------------
-- Suppliers and supplier items (the hub)
-- ---------------------------------------------------------------------------
create table public.supplier (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  name text not null,
  contact_name text,
  email text,
  phone text,
  address text,
  order_method public.order_method,
  order_days smallint[] not null default '{}',   -- 0 = Sunday ... 6 = Saturday
  cutoff_time time,
  minimum_order numeric(12, 2),
  code_prefixes text[] not null default '{}',    -- prefixes this supplier adds to codes on invoices
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (location_id, name)
);

create table public.supplier_item (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  supplier_id uuid not null,
  item_id uuid not null,               -- maps to exactly one item
  supplier_code text,
  supplier_code_normalized text,
  description text not null,
  pack_description text,               -- as the supplier writes it, e.g. "6 x 5 LB"
  units_per_pack numeric(14, 6) not null check (units_per_pack > 0), -- in the item's base count unit
  priced_by public.priced_by not null default 'pack',  -- catch-weight items are priced per lb
  last_price numeric(12, 4),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, supplier_id) references public.supplier (location_id, id),
  foreign key (location_id, item_id) references public.item (location_id, id)
);
create unique index supplier_item_code_idx
  on public.supplier_item (supplier_id, supplier_code_normalized)
  where supplier_code_normalized is not null;
create index supplier_item_item_idx on public.supplier_item (item_id);

create table public.price_history (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  supplier_item_id uuid not null,
  price numeric(12, 4) not null,
  effective_date date not null,
  source public.price_source not null,
  invoice_line_id uuid,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, supplier_item_id) references public.supplier_item (location_id, id)
);
create index price_history_item_date_idx on public.price_history (supplier_item_id, effective_date desc);

-- ---------------------------------------------------------------------------
-- Orders
-- ---------------------------------------------------------------------------
create table public.purchase_order (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  supplier_id uuid not null,
  status public.order_status not null default 'draft',
  expected_delivery_date date,
  notes text,
  created_by uuid,
  approved_by uuid,
  approved_at timestamptz,
  sent_at timestamptz,
  sent_via public.order_method,
  tracking_token uuid not null default gen_random_uuid() unique,  -- for the link the supplier opens
  opened_at timestamptz,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, supplier_id) references public.supplier (location_id, id)
);
create index purchase_order_delivery_idx on public.purchase_order (location_id, expected_delivery_date);

create table public.purchase_order_line (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  purchase_order_id uuid not null,
  supplier_item_id uuid not null,
  qty_ordered numeric(14, 4) not null check (qty_ordered > 0),
  unit_price numeric(12, 4),
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, purchase_order_id) references public.purchase_order (location_id, id) on delete cascade,
  foreign key (location_id, supplier_item_id) references public.supplier_item (location_id, id)
);
create index purchase_order_line_order_idx on public.purchase_order_line (purchase_order_id);

-- ---------------------------------------------------------------------------
-- Receiving
-- ---------------------------------------------------------------------------
create table public.receipt (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  supplier_id uuid not null,
  purchase_order_id uuid,              -- a delivery with no order can still be received
  status public.receipt_status not null default 'draft',
  received_at timestamptz,
  received_by uuid,
  receiver_name text,
  paperwork_photo_path text,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, supplier_id) references public.supplier (location_id, id),
  foreign key (location_id, purchase_order_id) references public.purchase_order (location_id, id)
);
create index receipt_order_idx on public.receipt (purchase_order_id);

create table public.receipt_line (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  receipt_id uuid not null,
  supplier_item_id uuid not null,
  purchase_order_line_id uuid,
  qty_ordered numeric(14, 4),
  qty_received numeric(14, 4) not null check (qty_received >= 0),
  actual_weight_lb numeric(12, 3),
  temperature_f numeric(5, 1),
  problem public.receipt_problem,
  problem_photo_path text,
  note text,
  unit_price numeric(12, 4),           -- last known price at the time of receiving
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, receipt_id) references public.receipt (location_id, id) on delete cascade,
  foreign key (location_id, supplier_item_id) references public.supplier_item (location_id, id),
  foreign key (location_id, purchase_order_line_id) references public.purchase_order_line (location_id, id)
);
create index receipt_line_receipt_idx on public.receipt_line (receipt_id);

-- ---------------------------------------------------------------------------
-- Invoices and credits
-- ---------------------------------------------------------------------------
create table public.invoice (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  supplier_id uuid,                    -- empty until the supplier is identified from the invoice itself
  purchase_order_id uuid,
  receipt_id uuid,
  status public.invoice_status not null default 'received',
  source public.invoice_source not null,
  file_path text,
  invoice_number text,
  invoice_date date,
  subtotal numeric(12, 2),
  tax numeric(12, 2),
  total numeric(12, 2),
  hold_reason text,
  approved_by uuid,
  posted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, supplier_id) references public.supplier (location_id, id),
  foreign key (location_id, purchase_order_id) references public.purchase_order (location_id, id),
  foreign key (location_id, receipt_id) references public.receipt (location_id, id)
);
-- Duplicate check: the same supplier cannot have two live invoices with the same number.
create unique index invoice_supplier_number_idx
  on public.invoice (supplier_id, invoice_number)
  where supplier_id is not null and invoice_number is not null and status not in ('duplicate', 'rejected');
create index invoice_dup_lookup_idx on public.invoice (supplier_id, invoice_date, total);

create table public.invoice_line (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  invoice_id uuid not null,
  line_number integer not null,
  line_type public.invoice_line_type not null default 'item',
  raw_code text,
  raw_description text,
  qty numeric(14, 4),
  unit text,
  unit_price numeric(12, 4),
  line_total numeric(12, 2) not null,
  supplier_item_id uuid,               -- empty until matched
  receipt_line_id uuid,
  converted_qty numeric(14, 4),        -- in the item's base count unit
  price_flagged boolean not null default false,
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (invoice_id, line_number),
  foreign key (location_id, invoice_id) references public.invoice (location_id, id) on delete cascade,
  foreign key (location_id, supplier_item_id) references public.supplier_item (location_id, id),
  foreign key (location_id, receipt_line_id) references public.receipt_line (location_id, id)
);

alter table public.price_history
  add foreign key (location_id, invoice_line_id) references public.invoice_line (location_id, id);

create table public.credit (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  supplier_id uuid not null,
  receipt_line_id uuid,
  invoice_line_id uuid,
  reason public.credit_reason not null,
  status public.credit_status not null default 'open',
  qty numeric(14, 4),
  amount numeric(12, 2),
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, supplier_id) references public.supplier (location_id, id),
  foreign key (location_id, receipt_line_id) references public.receipt_line (location_id, id),
  foreign key (location_id, invoice_line_id) references public.invoice_line (location_id, id)
);

-- ---------------------------------------------------------------------------
-- Counts
-- ---------------------------------------------------------------------------
create table public.stock_count (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  storage_area_id uuid,                -- empty for a full count across all areas
  count_type public.count_type not null,
  status public.count_status not null default 'in_progress',
  count_date date not null,
  counted_by uuid,
  -- Set by the phone, so an offline count that syncs twice is stored once.
  client_id uuid unique,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  locked_at timestamptz,
  locked_by uuid,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, storage_area_id) references public.storage_area (location_id, id)
);
create index stock_count_date_idx on public.stock_count (location_id, count_date desc);

create table public.stock_count_line (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  stock_count_id uuid not null,
  item_id uuid not null,
  storage_area_id uuid not null,
  qty_by_unit jsonb not null default '{}'::jsonb,  -- mixed units as counted, e.g. {"case": 2, "each": 7}
  qty_base numeric(14, 4) not null,                -- the same amount in the item's base count unit
  expected_qty_base numeric(14, 4),
  recounted boolean not null default false,
  photo_path text,
  note text,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (stock_count_id, item_id, storage_area_id),
  foreign key (location_id, stock_count_id) references public.stock_count (location_id, id) on delete cascade,
  foreign key (location_id, item_id) references public.item (location_id, id),
  foreign key (location_id, storage_area_id) references public.storage_area (location_id, id)
);

-- ---------------------------------------------------------------------------
-- Recipes and sales (phase 4; schema only)
-- ---------------------------------------------------------------------------
create table public.recipe (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  name text not null,
  is_sub_recipe boolean not null default false,
  yield_qty numeric(14, 4) not null default 1 check (yield_qty > 0),
  yield_unit text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (location_id, name)
);

create table public.recipe_line (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  recipe_id uuid not null,
  item_id uuid,
  sub_recipe_id uuid,
  qty numeric(14, 6) not null check (qty > 0),
  unit text not null,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  foreign key (location_id, recipe_id) references public.recipe (location_id, id) on delete cascade,
  foreign key (location_id, item_id) references public.item (location_id, id),
  foreign key (location_id, sub_recipe_id) references public.recipe (location_id, id),
  constraint recipe_line_one_source check ((item_id is null) <> (sub_recipe_id is null)),
  constraint recipe_line_not_itself check (sub_recipe_id is null or sub_recipe_id <> recipe_id)
);

-- A recipe can be sold as a Toast menu item or as a modifier.
create table public.recipe_toast_link (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  recipe_id uuid not null,
  kind public.toast_link_kind not null,
  toast_guid text not null,
  created_at timestamptz not null default now(),
  unique (location_id, id),
  unique (location_id, kind, toast_guid),
  foreign key (location_id, recipe_id) references public.recipe (location_id, id) on delete cascade
);

create table public.sales_day (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  business_date date not null,
  net_sales numeric(14, 2) not null default 0,
  imported_at timestamptz not null default now(),
  unique (location_id, id),
  unique (location_id, business_date)
);

create table public.sales_day_item (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  sales_day_id uuid not null,
  kind public.toast_link_kind not null,
  toast_guid text not null,
  name text,
  qty_sold numeric(14, 4) not null default 0,
  net_sales numeric(14, 2) not null default 0,
  unique (location_id, id),
  unique (sales_day_id, kind, toast_guid),
  foreign key (location_id, sales_day_id) references public.sales_day (location_id, id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Alerts and change log
-- ---------------------------------------------------------------------------
create table public.alert (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.location (id),
  type public.alert_type not null,
  payload jsonb not null default '{}'::jsonb,
  sent_to_bunos_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (location_id, id)
);
create index alert_open_idx on public.alert (location_id, created_at desc) where resolved_at is null;

create table public.change_log (
  id bigint generated always as identity primary key,
  location_id uuid,
  table_name text not null,
  row_id uuid,
  action text not null check (action in ('insert', 'update', 'delete')),
  changed_by uuid,
  changed_at timestamptz not null default now(),
  old_row jsonb,
  new_row jsonb
);
create index change_log_row_idx on public.change_log (table_name, row_id, changed_at desc);
create index change_log_location_idx on public.change_log (location_id, changed_at desc);
