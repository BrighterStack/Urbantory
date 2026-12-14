import { normalizeSupplierCode } from "@/lib/catalog/supplier-code";
import type { Queryable } from "@/lib/db";

// Everything the screens read and write: catalog, stock on hand, counts, orders, receiving.
// Every function takes a connection that is already running as the signed-in person
// (see withUser in lib/db.ts), so the database security rules apply to all of it.

/** A problem the person can fix (shown to them as-is). Anything else is treated as a bug. */
export class UserError extends Error {}

/** Tidies a list of count units: lower case, no blanks, no repeats. */
export function cleanUnits(units: string[]): string[] {
  const out = [...new Set(units.map((u) => u.trim().toLowerCase()).filter(Boolean))];
  if (out.length === 0) throw new UserError("Keep at least one count unit.");
  if (out.length > 40) throw new UserError("That is too many count units (40 at most).");
  if (out.some((u) => u.length > 20)) throw new UserError("A count unit can be 20 letters at most.");
  return out;
}

/** The units items can be counted in at this location (an admin sets the list in Settings). */
export async function listCountUnits(q: Queryable, locationId: string): Promise<string[]> {
  const res = await q.query(`select count_units as units from location where id = $1`, [locationId]);
  return (res.rows[0] as { units: string[] } | undefined)?.units ?? [];
}

export const COST_GROUPS = ["food", "beverage", "packaging", "supplies"] as const;
export type CostGroup = (typeof COST_GROUPS)[number];
export const PROBLEMS = ["short", "damaged", "wrong_item", "substitution", "refused"] as const;
export type Problem = (typeof PROBLEMS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

async function rows<T>(q: Queryable, text: string, params: unknown[] = []): Promise<T[]> {
  return (await q.query(text, params)).rows as T[];
}

// ---------------------------------------------------------------------------
// Stock on hand
// ---------------------------------------------------------------------------
// On hand = each item's latest counted amount in each area it is kept in + deliveries received since.
// ("Used" is not subtracted yet: that needs recipes and sales, which come in a later phase.)
// On order = quantities on orders that are approved or sent but not yet received.
// $1 is always the location id.
const STOCK_CTE = `
  with area_line as (
    -- For each item in each area it is kept in: its line on the most recent count of that area
    -- that included it. An item skipped on a later sheet keeps its last counted amount.
    select distinct on (l.item_id, l.storage_area_id) l.item_id, l.qty_base, c.submitted_at
    from stock_count_line l
    join stock_count c on c.id = l.stock_count_id
    join item_storage s on s.item_id = l.item_id and s.storage_area_id = l.storage_area_id
    where c.location_id = $1 and c.status in ('submitted', 'locked') and c.storage_area_id is not null
    order by l.item_id, l.storage_area_id, c.submitted_at desc
  ),
  counted as (
    -- Deliveries are added from the item's newest count on, so one kept in two areas is not added twice.
    select item_id, sum(qty_base) as qty, max(submitted_at) as since from area_line group by item_id
  ),
  received as (
    select si.item_id,
           sum(case when si.priced_by = 'weight' and rl.actual_weight_lb is not null then rl.actual_weight_lb
                    else rl.qty_received * si.units_per_pack end) as qty
    from receipt_line rl
    join receipt r on r.id = rl.receipt_id and r.status = 'submitted'
    join supplier_item si on si.id = rl.supplier_item_id
    left join counted c on c.item_id = si.item_id
    where rl.location_id = $1 and rl.problem is distinct from 'refused'
      and (c.since is null or r.received_at > c.since)
    group by si.item_id
  ),
  on_order as (
    select si.item_id, sum(pl.qty_ordered * si.units_per_pack) as qty
    from purchase_order_line pl
    join purchase_order po on po.id = pl.purchase_order_id and po.status in ('pending_approval', 'approved', 'sent')
    join supplier_item si on si.id = pl.supplier_item_id
    where pl.location_id = $1
    group by si.item_id
  ),
  stock as (
    select i.id as item_id,
           (coalesce(c.qty, 0) + coalesce(r.qty, 0))::float8 as on_hand,
           coalesce(o.qty, 0)::float8 as on_order,
           (c.item_id is not null) as counted
    from item i
    left join counted c on c.item_id = i.id
    left join received r on r.item_id = i.id
    left join on_order o on o.item_id = i.id
    where i.location_id = $1
  )`;

// ---------------------------------------------------------------------------
// Storage areas
// ---------------------------------------------------------------------------
export type Area = {
  id: string;
  name: string;
  sortOrder: number;
  active: boolean;
  itemCount: number;
  lastCountedAt: string | null;
  countedToday: boolean;
};

export function listAreas(q: Queryable, locationId: string): Promise<Area[]> {
  return rows<Area>(
    q,
    `select a.id, a.name, a.sort_order as "sortOrder", a.active,
            (select count(*)::int from item_storage s join item i on i.id = s.item_id and i.active
              where s.storage_area_id = a.id) as "itemCount",
            to_char(lc.at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "lastCountedAt",
            coalesce((lc.at at time zone l.timezone)::date = (now() at time zone l.timezone)::date, false) as "countedToday"
     from storage_area a
     join location l on l.id = a.location_id
     left join lateral (
       select max(c.submitted_at) as at from stock_count c
       where c.storage_area_id = a.id and c.status in ('submitted', 'locked')) lc on true
     where a.location_id = $1
     order by a.active desc, a.sort_order, a.name`,
    [locationId],
  );
}

export async function saveArea(
  q: Queryable,
  locationId: string,
  input: { id?: string | null; name: string; sortOrder: number; active: boolean },
): Promise<boolean> {
  const name = input.name.trim();
  if (!name) throw new UserError("Give the storage area a name.");
  const res = input.id
    ? await q.query(
        `update storage_area set name = $3, sort_order = $4, active = $5 where id = $2 and location_id = $1 returning id`,
        [locationId, input.id, name, input.sortOrder, input.active],
      )
    : await q.query(`insert into storage_area (location_id, name, sort_order) values ($1, $2, $3) returning id`, [
        locationId,
        name,
        input.sortOrder,
      ]);
  return res.rows.length > 0;
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------
export type Supplier = {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  orderMethod: "email" | "sms" | null;
  orderDays: number[];
  cutoffTime: string | null;
  /** Days from placing an order to it arriving (0 = same day). */
  leadDays: number;
  minimumOrder: number | null;
  codePrefixes: string[];
  active: boolean;
  itemCount: number;
};

const SUPPLIER_COLUMNS = `s.id, s.name, s.contact_name as "contactName", s.email, s.phone,
  s.order_method::text as "orderMethod", s.order_days as "orderDays",
  to_char(s.cutoff_time, 'HH24:MI') as "cutoffTime", s.lead_days::int as "leadDays", s.minimum_order::float8 as "minimumOrder",
  s.code_prefixes as "codePrefixes", s.active,
  (select count(*)::int from supplier_item si where si.supplier_id = s.id and si.active) as "itemCount"`;

export function listSuppliers(q: Queryable, locationId: string): Promise<Supplier[]> {
  return rows<Supplier>(
    q,
    `select ${SUPPLIER_COLUMNS} from supplier s where s.location_id = $1 order by s.active desc, s.name`,
    [locationId],
  );
}

export async function getSupplier(q: Queryable, locationId: string, id: string): Promise<Supplier | null> {
  if (!isUuid(id)) return null;
  const res = await rows<Supplier>(
    q,
    `select ${SUPPLIER_COLUMNS} from supplier s where s.location_id = $1 and s.id = $2`,
    [locationId, id],
  );
  return res[0] ?? null;
}

export type SupplierInput = {
  id?: string | null;
  name: string;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  orderMethod?: "email" | "sms" | null;
  orderDays?: number[];
  cutoffTime?: string | null;
  leadDays?: number | null;
  minimumOrder?: number | null;
  codePrefixes?: string[];
  active?: boolean;
};

export async function saveSupplier(q: Queryable, locationId: string, input: SupplierInput): Promise<string | null> {
  const name = input.name.trim();
  if (!name) throw new UserError("Give the supplier a name.");
  if (input.cutoffTime && !/^\d{2}:\d{2}$/.test(input.cutoffTime)) throw new UserError("Cutoff time is not valid.");
  const lead = input.leadDays ?? 1;
  if (!(Number.isInteger(lead) && lead >= 0 && lead <= 14)) throw new UserError("Days until delivery must be a whole number from 0 to 14.");
  const days = [...new Set((input.orderDays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  const prefixes = (input.codePrefixes ?? []).map((p) => p.trim().toUpperCase()).filter(Boolean);
  const values = [
    locationId,
    name,
    input.contactName?.trim() || null,
    input.email?.trim().toLowerCase() || null,
    input.phone?.trim() || null,
    input.orderMethod ?? null,
    days,
    input.cutoffTime || null,
    input.minimumOrder ?? null,
    prefixes,
    input.active ?? true,
    lead,
  ];
  const res = input.id
    ? await rows<{ id: string }>(
        q,
        `update supplier set name = $2, contact_name = $3, email = $4, phone = $5, order_method = $6::public.order_method,
                order_days = $7::smallint[], cutoff_time = $8::time, minimum_order = $9, code_prefixes = $10::text[], active = $11, lead_days = $12
         where location_id = $1 and id = $13 returning id`,
        [...values, input.id],
      )
    : await rows<{ id: string }>(
        q,
        `insert into supplier (location_id, name, contact_name, email, phone, order_method, order_days, cutoff_time,
                               minimum_order, code_prefixes, active, lead_days)
         values ($1, $2, $3, $4, $5, $6::public.order_method, $7::smallint[], $8::time, $9, $10::text[], $11, $12) returning id`,
        values,
      );
  return res[0]?.id ?? null;
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------
export type ItemRow = {
  id: string;
  name: string;
  costGroup: CostGroup;
  category: string | null;
  baseUnit: string | null;
  par: number | null;
  min: number | null;
  onHand: number;
  onOrder: number;
  counted: boolean;
  active: boolean;
  reviewed: boolean;
  supplierCount: number;
};

export const ITEM_PAGE_SIZE = 100;
export type ItemFilter = { search?: string; group?: string; below?: boolean; page?: number };

/** One page of the Items list, searched and filtered in the database so a big catalog stays quick. */
export async function listItemsPage(q: Queryable, locationId: string, filter: ItemFilter = {}): Promise<{ items: ItemRow[]; matching: number; total: number }> {
  const search = (filter.search ?? "").trim().toLowerCase();
  const group = (COST_GROUPS as readonly string[]).includes(filter.group ?? "") ? filter.group! : null;
  const page = Math.max(1, Math.floor(filter.page ?? 1));
  const found = await rows<ItemRow & { matching: number; total: number }>(
    q,
    `${STOCK_CTE},
     hit as (
       select i.id, s.on_hand, s.on_order, s.counted
       from item i join stock s on s.item_id = i.id
       where i.location_id = $1
         and ($2::text is null or i.cost_group::text = $2)
         and (not $3::boolean or (i.active and s.counted and i.par is not null and s.on_hand + s.on_order < i.par))
         and ($4 = '' or lower(i.name) like '%' || $4 || '%' or lower(coalesce(i.category, '')) like '%' || $4 || '%'
              or exists (select 1 from supplier_item si join supplier sp on sp.id = si.supplier_id
                         where si.item_id = i.id and (lower(si.description) like '%' || $4 || '%' or lower(coalesce(si.supplier_code, '')) like '%' || $4 || '%' or lower(sp.name) like '%' || $4 || '%')))
     )
     select i.id, i.name, i.cost_group::text as "costGroup", i.category,
            (select u.unit from item_unit u where u.item_id = i.id and u.position = 1) as "baseUnit",
            i.par::float8 as par, i.min::float8 as min, h.on_hand as "onHand", h.on_order as "onOrder", h.counted,
            i.active, i.reviewed,
            (select count(*)::int from supplier_item si where si.item_id = i.id and si.active) as "supplierCount",
            (select count(*)::int from hit) as matching,
            (select count(*)::int from item x where x.location_id = $1) as total
     from hit h join item i on i.id = h.id
     order by i.active desc, i.name
     limit $5 offset $6`,
    [locationId, group, filter.below === true, search.replace(/[%_\\]/g, ""), ITEM_PAGE_SIZE, (page - 1) * ITEM_PAGE_SIZE],
  );
  let total = found[0]?.total;
  if (total === undefined) total = (await rows<{ n: number }>(q, `select count(*)::int as n from item where location_id = $1`, [locationId]))[0]?.n ?? 0;
  return { items: found.map((f) => { const i: ItemRow & { matching?: number; total?: number } = { ...f }; delete i.matching; delete i.total; return i; }), matching: found[0]?.matching ?? 0, total };
}

export function listItems(q: Queryable, locationId: string): Promise<ItemRow[]> {
  return rows<ItemRow>(
    q,
    `${STOCK_CTE}
     select i.id, i.name, i.cost_group::text as "costGroup", i.category,
            (select u.unit from item_unit u where u.item_id = i.id and u.position = 1) as "baseUnit",
            i.par::float8 as par, i.min::float8 as min, s.on_hand as "onHand", s.on_order as "onOrder", s.counted,
            i.active, i.reviewed,
            (select count(*)::int from supplier_item si where si.item_id = i.id and si.active) as "supplierCount"
     from item i join stock s on s.item_id = i.id
     where i.location_id = $1
     order by i.active desc, i.name`,
    [locationId],
  );
}

export type ItemUnit = { unit: string; factor: number };
export type SupplierItem = {
  id: string;
  supplierId: string;
  supplierName: string;
  itemId: string;
  itemName: string;
  code: string | null;
  description: string;
  packDescription: string | null;
  unitsPerPack: number;
  pricedBy: "pack" | "weight";
  lastPrice: number | null;
  active: boolean;
};
export type ItemDetail = {
  id: string;
  name: string;
  costGroup: CostGroup;
  category: string | null;
  par: number | null;
  min: number | null;
  priceJumpPct: number | null;
  isCatchWeight: boolean;
  requiresTemperature: boolean;
  reviewed: boolean;
  active: boolean;
  units: ItemUnit[];
  areaIds: string[];
  supplierItems: SupplierItem[];
};

const SUPPLIER_ITEM_COLUMNS = `si.id, si.supplier_id as "supplierId", sp.name as "supplierName", si.item_id as "itemId",
  it.name as "itemName", si.supplier_code as code, si.description, si.pack_description as "packDescription",
  si.units_per_pack::float8 as "unitsPerPack", si.priced_by::text as "pricedBy", si.last_price::float8 as "lastPrice", si.active`;
const SUPPLIER_ITEM_FROM = `from supplier_item si join supplier sp on sp.id = si.supplier_id join item it on it.id = si.item_id`;

export type PriceComparison = { id: string; supplierName: string; description: string; perUnit: number; cheapest: boolean };

/**
 * What each supplier charges for ONE count unit of the item (not per case, so different pack
 * sizes compare fairly; items sold by weight are already priced per lb). Cheapest first.
 */
export function comparePrices(supplierItems: SupplierItem[]): PriceComparison[] {
  const priced = supplierItems
    .filter((s) => s.active && s.lastPrice != null && s.lastPrice > 0 && s.unitsPerPack > 0)
    .map((s) => ({
      id: s.id,
      supplierName: s.supplierName,
      description: s.description,
      perUnit: s.pricedBy === "weight" ? s.lastPrice! : s.lastPrice! / s.unitsPerPack,
    }))
    .sort((a, b) => a.perUnit - b.perUnit);
  return priced.map((p, i) => ({ ...p, cheapest: i === 0 && priced.length > 1 && p.perUnit < priced[1].perUnit }));
}

export async function getItem(q: Queryable, locationId: string, id: string): Promise<ItemDetail | null> {
  if (!isUuid(id)) return null;
  const item = (
    await rows<Omit<ItemDetail, "units" | "areaIds" | "supplierItems">>(
      q,
      `select i.id, i.name, i.cost_group::text as "costGroup", i.category, i.par::float8 as par, i.min::float8 as min,
              i.price_jump_pct::float8 as "priceJumpPct", i.is_catch_weight as "isCatchWeight", i.requires_temperature as "requiresTemperature", i.reviewed, i.active
       from item i where i.location_id = $1 and i.id = $2`,
      [locationId, id],
    )
  )[0];
  if (!item) return null;
  const units = await rows<ItemUnit>(
    q,
    `select unit, to_base_factor::float8 as factor from item_unit where item_id = $1 order by position`,
    [id],
  );
  const areas = await rows<{ id: string }>(q, `select storage_area_id as id from item_storage where item_id = $1`, [id]);
  const supplierItems = await rows<SupplierItem>(
    q,
    `select ${SUPPLIER_ITEM_COLUMNS} ${SUPPLIER_ITEM_FROM} where si.location_id = $1 and si.item_id = $2 order by sp.name`,
    [locationId, id],
  );
  return { ...item, units, areaIds: areas.map((a) => a.id), supplierItems };
}

export function listSupplierItems(q: Queryable, locationId: string, supplierId: string): Promise<SupplierItem[]> {
  return rows<SupplierItem>(
    q,
    `select ${SUPPLIER_ITEM_COLUMNS} ${SUPPLIER_ITEM_FROM}
     where si.location_id = $1 and si.supplier_id = $2 order by si.active desc, it.name`,
    [locationId, supplierId],
  );
}

export type ItemInput = {
  id?: string | null;
  name: string;
  costGroup: CostGroup;
  category?: string | null;
  par?: number | null;
  min?: number | null;
  /** Flag a price move bigger than this % for this item. Empty uses the site's setting. */
  priceJumpPct?: number | null;
  isCatchWeight?: boolean;
  requiresTemperature?: boolean;
  reviewed?: boolean;
  active?: boolean;
  /** First unit is the base unit (what par and min are in). Up to 4. */
  units: ItemUnit[];
  areaIds: string[];
};

export async function saveItem(q: Queryable, locationId: string, input: ItemInput): Promise<string | null> {
  const name = input.name.trim();
  if (!name) throw new UserError("Give the item a name.");
  if (!COST_GROUPS.includes(input.costGroup)) throw new UserError("Choose a cost group.");
  const units = input.units.map((u) => ({ unit: u.unit.trim().toLowerCase(), factor: u.factor })).filter((u) => u.unit);
  if (units.length === 0) throw new UserError("Add the unit this item is counted in (for example: each, lb, case).");
  if (units.length > 4) throw new UserError("An item can have at most 4 count units.");
  if (new Set(units.map((u) => u.unit)).size !== units.length) throw new UserError("Each count unit must have a different name.");
  units[0].factor = 1;
  if (units.some((u) => !(u.factor > 0))) throw new UserError("Each extra unit needs how many base units it holds.");
  // Units come from the location's own list (set by an admin). A unit the item already has stays allowed.
  const allowed = new Set(await listCountUnits(q, locationId));
  if (isUuid(input.id)) {
    for (const u of await rows<{ unit: string }>(q, `select unit from item_unit where location_id = $1 and item_id = $2`, [locationId, input.id])) allowed.add(u.unit);
  }
  const unknown = units.filter((u) => !allowed.has(u.unit)).map((u) => u.unit);
  if (unknown.length) throw new UserError(`"${unknown.join('", "')}" is not on this location's list of count units. An admin can add it in Settings.`);
  if (!input.areaIds.every(isUuid)) throw new UserError("Storage area not found.");
  if (input.priceJumpPct != null && !(input.priceJumpPct > 0 && input.priceJumpPct <= 500)) {
    throw new UserError("The price alert % must be between 1 and 500.");
  }

  const values = [
    locationId,
    name,
    input.costGroup,
    input.category?.trim() || null,
    input.par ?? null,
    input.min ?? null,
    input.isCatchWeight ?? false,
    input.requiresTemperature ?? false,
    input.reviewed ?? false,
    input.active ?? true,
    input.priceJumpPct ?? null,
  ];
  const saved = input.id
    ? await rows<{ id: string }>(
        q,
        `update item set name = $2, cost_group = $3::public.cost_group, category = $4, par = $5, min = $6,
                is_catch_weight = $7, requires_temperature = $8, reviewed = $9, active = $10, price_jump_pct = $11
         where location_id = $1 and id = $12 returning id`,
        [...values, input.id],
      )
    : await rows<{ id: string }>(
        q,
        `insert into item (location_id, name, cost_group, category, par, min, is_catch_weight, requires_temperature, reviewed, active, price_jump_pct)
         values ($1, $2, $3::public.cost_group, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
        values,
      );
  const id = saved[0]?.id;
  if (!id) return null;

  await q.query(`delete from item_unit where item_id = $1`, [id]);
  for (const [index, u] of units.entries()) {
    await q.query(`insert into item_unit (location_id, item_id, position, unit, to_base_factor) values ($1, $2, $3, $4, $5)`, [
      locationId,
      id,
      index + 1,
      u.unit,
      u.factor,
    ]);
  }

  await q.query(`delete from item_storage where item_id = $1 and storage_area_id <> all($2::uuid[])`, [id, input.areaIds]);
  for (const areaId of input.areaIds) {
    await q.query(
      `insert into item_storage (location_id, item_id, storage_area_id) values ($1, $2, $3)
       on conflict (item_id, storage_area_id) do nothing`,
      [locationId, id, areaId],
    );
  }
  return id;
}

export type SupplierItemInput = {
  id?: string | null;
  itemId: string;
  supplierId: string;
  code?: string | null;
  description: string;
  packDescription?: string | null;
  unitsPerPack: number;
  pricedBy: "pack" | "weight";
  price?: number | null;
  active?: boolean;
};

/** Saves how a supplier sells an item. A changed price is added to the price history, never overwritten. */
export async function saveSupplierItem(q: Queryable, locationId: string, input: SupplierItemInput): Promise<string | null> {
  const description = input.description.trim();
  if (!description) throw new UserError("Add the supplier's description of the product.");
  if (!(input.unitsPerPack > 0)) throw new UserError("Say how many count units come in one pack.");
  if (!isUuid(input.itemId) || !isUuid(input.supplierId)) throw new UserError("Choose a supplier.");
  const code = input.code?.trim() || null;
  const values = [
    locationId,
    input.supplierId,
    input.itemId,
    code,
    normalizeSupplierCode(code),
    description,
    input.packDescription?.trim() || null,
    input.unitsPerPack,
    input.pricedBy,
    input.active ?? true,
  ];

  let id: string | undefined;
  let previousPrice: number | null = null;
  try {
    if (input.id) {
      const before = await rows<{ price: number | null }>(
        q,
        `select last_price::float8 as price from supplier_item where id = $1 and location_id = $2`,
        [input.id, locationId],
      );
      previousPrice = before[0]?.price ?? null;
      id = (
        await rows<{ id: string }>(
          q,
          `update supplier_item set supplier_id = $2, item_id = $3, supplier_code = $4, supplier_code_normalized = $5,
                  description = $6, pack_description = $7, units_per_pack = $8, priced_by = $9::public.priced_by, active = $10
           where location_id = $1 and id = $11 returning id`,
          [...values, input.id],
        )
      )[0]?.id;
    } else {
      id = (
        await rows<{ id: string }>(
          q,
          `insert into supplier_item (location_id, supplier_id, item_id, supplier_code, supplier_code_normalized,
                                      description, pack_description, units_per_pack, priced_by, active)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9::public.priced_by, $10) returning id`,
          values,
        )
      )[0]?.id;
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("supplier_item_code_idx")) {
      throw new UserError("That supplier already has a product with this code.");
    }
    throw err;
  }
  if (!id) return null;

  if (input.price != null && input.price >= 0 && input.price !== previousPrice) {
    await q.query(
      `insert into price_history (location_id, supplier_item_id, price, effective_date, source)
       values ($1, $2, $3, current_date, 'manual')`,
      [locationId, id, input.price],
    );
    await q.query(`update supplier_item set last_price = $2 where id = $1`, [id, input.price]);
  }
  return id;
}

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------
export type CountSheetItem = {
  id: string;
  name: string;
  units: ItemUnit[];
  lastQty: number | null;
  category: string | null;
  /** Par and minimum, in the item's base unit. */
  par: number | null;
  min: number | null;
  /** How the item arrives: each supplier's pack, so the person counting knows what one "case" or "each" is. */
  packs: { supplierName: string; description: string; packDescription: string | null; unitsPerPack: number; code: string | null }[];
};

/** The items in one storage area, in walking order, each with its count units (largest first). */
export function getCountSheet(q: Queryable, locationId: string, areaId: string): Promise<CountSheetItem[]> {
  return rows<CountSheetItem>(
    q,
    `select i.id, i.name, i.category, i.par::float8 as par, i.min::float8 as min,
            coalesce((select json_agg(json_build_object('unit', u.unit, 'factor', u.to_base_factor::float8)
                                      order by u.to_base_factor desc)
                      from item_unit u where u.item_id = i.id), '[]'::json) as units,
            coalesce((select json_agg(json_build_object('supplierName', sp.name, 'description', si.description, 'packDescription', si.pack_description,
                                                        'unitsPerPack', si.units_per_pack::float8, 'code', si.supplier_code) order by sp.name, si.description)
                      from supplier_item si join supplier sp on sp.id = si.supplier_id
                      where si.item_id = i.id and si.active), '[]'::json) as packs,
            (select l.qty_base::float8 from stock_count_line l
               join stock_count c on c.id = l.stock_count_id and c.status in ('submitted', 'locked')
              where l.item_id = i.id and l.storage_area_id = s.storage_area_id
              order by c.submitted_at desc limit 1) as "lastQty"
     from item_storage s join item i on i.id = s.item_id and i.active
     where s.location_id = $1 and s.storage_area_id = $2
     order by s.sort_order, i.name`,
    [locationId, areaId],
  );
}

export type WalkOrderItem = { itemId: string; name: string };

/** The items kept in an area, in the order the count sheet lists them. */
export function listWalkOrder(q: Queryable, locationId: string, areaId: string): Promise<WalkOrderItem[]> {
  return rows<WalkOrderItem>(
    q,
    `select i.id as "itemId", i.name
     from item_storage s join item i on i.id = s.item_id and i.active
     where s.location_id = $1 and s.storage_area_id = $2
     order by s.sort_order, i.name`,
    [locationId, areaId],
  );
}

/**
 * Set the order items appear in on an area's count sheet. Positions are whatever numbers the
 * person typed; they are tidied to 1, 2, 3... (ties go by name). Returns false when nothing was
 * saved (not allowed, or no such area).
 */
export async function saveWalkOrder(q: Queryable, locationId: string, areaId: string, positions: { itemId: string; position: number }[]): Promise<boolean> {
  if (!isUuid(areaId)) return false;
  const given = new Map(positions.filter((p) => isUuid(p.itemId)).map((p) => [p.itemId, p.position]));
  const current = await listWalkOrder(q, locationId, areaId);
  const ordered = current
    .map((item, index) => ({ ...item, at: given.get(item.itemId) ?? Number.MAX_SAFE_INTEGER, was: index }))
    .sort((a, b) => a.at - b.at || a.name.localeCompare(b.name) || a.was - b.was);
  let changed = 0;
  for (const [index, item] of ordered.entries()) {
    const res = await q.query(
      `update item_storage set sort_order = $4 where location_id = $1 and storage_area_id = $2 and item_id = $3 returning id`,
      [locationId, areaId, item.itemId, index + 1],
    );
    changed += res.rows.length;
  }
  return changed > 0;
}

export type CountEntry = { itemId: string; qty: Record<string, number> };
export type CountGap = { itemId: string; name: string; counted: number; expected: number; unit: string };

/**
 * Before a count is saved: which amounts are higher than is possible (last count + deliveries
 * since)? The phone asks the counter to count those again. Same rule as the database's own check,
 * which still raises an alert if the recount is also off.
 */
export async function findCountGaps(q: Queryable, locationId: string, areaId: string, entries: CountEntry[]): Promise<CountGap[]> {
  if (!isUuid(areaId)) return [];
  const sheet = await getCountSheet(q, locationId, areaId);
  const counted = new Map<string, number>();
  for (const e of entries) {
    const item = sheet.find((i) => i.id === e.itemId);
    if (!item) continue;
    let base = 0;
    let any = false;
    for (const u of item.units) {
      const n = e.qty[u.unit];
      if (typeof n === "number" && Number.isFinite(n) && n >= 0) {
        base += n * u.factor;
        any = true;
      }
    }
    if (any) counted.set(item.id, base);
  }
  if (counted.size === 0) return [];
  const expected = await rows<{ itemId: string; expected: number }>(
    q,
    `select i.id as "itemId", (prev.qty_base + coalesce((
              select sum(rl.qty_received * si.units_per_pack) from receipt_line rl
              join receipt r on r.id = rl.receipt_id and r.received_at > prev.submitted_at
              join supplier_item si on si.id = rl.supplier_item_id and si.item_id = i.id
              where rl.problem is distinct from 'refused'), 0))::float8 as expected
     from item i
     cross join lateral (
       select l.qty_base, c.submitted_at from stock_count_line l
       join stock_count c on c.id = l.stock_count_id and c.status in ('submitted', 'locked') and c.submitted_at is not null
       where l.item_id = i.id and l.storage_area_id = $2 order by c.submitted_at desc limit 1) prev
     where i.location_id = $1 and i.id = any($3::uuid[]) and not i.is_catch_weight
       and (select count(*) from item_storage s where s.item_id = i.id) = 1`,
    [locationId, areaId, [...counted.keys()]],
  );
  const gaps: CountGap[] = [];
  for (const row of expected) {
    const got = counted.get(row.itemId)!;
    if (got > row.expected * 1.1 && got - row.expected >= 1) {
      const item = sheet.find((i) => i.id === row.itemId)!;
      gaps.push({ itemId: row.itemId, name: item.name, counted: got, expected: Math.round(row.expected * 100) / 100, unit: item.units.at(-1)?.unit ?? "" });
    }
  }
  return gaps;
}

/**
 * Save a finished count of one area. clientId comes from the phone, so the same count sent twice
 * (a retry on a bad connection) is stored once. Items left blank are not recorded.
 */
export async function submitCount(
  q: Queryable,
  locationId: string,
  input: { areaId: string; userId: string; clientId: string; entries: CountEntry[]; recounted?: string[]; /** When it was counted on the phone (ISO time). */ countedAt?: string | null },
): Promise<{ id: string; lines: number }> {
  if (!isUuid(input.areaId) || !isUuid(input.clientId)) throw new UserError("That count could not be saved.");
  const existing = await rows<{ id: string; lines: number }>(
    q,
    `select c.id, (select count(*)::int from stock_count_line l where l.stock_count_id = c.id) as lines
     from stock_count c where c.client_id = $1`,
    [input.clientId],
  );
  if (existing[0]) return existing[0];

  const sheet = await getCountSheet(q, locationId, input.areaId);
  const byId = new Map(sheet.map((item) => [item.id, item]));
  const lines: { itemId: string; qty: Record<string, number>; base: number }[] = [];
  for (const entry of input.entries) {
    const item = byId.get(entry.itemId);
    if (!item) continue;
    const qty: Record<string, number> = {};
    let base = 0;
    for (const u of item.units) {
      const n = entry.qty[u.unit];
      if (n == null || Number.isNaN(n)) continue;
      if (n < 0) throw new UserError(`${item.name}: a count cannot be negative.`);
      qty[u.unit] = n;
      base += n * u.factor;
    }
    if (Object.keys(qty).length > 0) lines.push({ itemId: item.id, qty, base });
  }
  if (lines.length === 0) throw new UserError("Nothing was counted. Enter at least one amount (0 is fine).");

  const countedAt = input.countedAt && !Number.isNaN(Date.parse(input.countedAt)) ? new Date(input.countedAt).toISOString() : null;
  const count = (
    await rows<{ id: string }>(
      q,
      `insert into stock_count (location_id, storage_area_id, count_type, status, count_date, counted_by, client_id, submitted_at)
       select $1, $2,
              case when extract(dow from t.at at time zone l.timezone) = l.weekly_count_dow then 'weekly' else 'daily' end::public.count_type,
              'submitted', (t.at at time zone l.timezone)::date, $3, $4, t.at
       from location l,
            -- A count made offline is dated when it was counted, as long as that is believable
            -- (not in the future, not more than 3 days old). Otherwise it is dated now.
            (select case when $5::timestamptz <= now() and $5::timestamptz > now() - interval '3 days' then $5::timestamptz else now() end as at) t
       where l.id = $1 returning id`,
      [locationId, input.areaId, input.userId, input.clientId, countedAt],
    )
  )[0];
  for (const line of lines) {
    await q.query(
      `insert into stock_count_line (location_id, stock_count_id, item_id, storage_area_id, qty_by_unit, qty_base, recounted)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [locationId, count.id, line.itemId, input.areaId, JSON.stringify(line.qty), line.base, (input.recounted ?? []).includes(line.itemId)],
    );
  }
  return { id: count.id, lines: lines.length };
}

/** True when today (at the site) is its weekly full-count day. */
export async function isWeeklyCountDay(q: Queryable, locationId: string): Promise<boolean> {
  const r = await rows<{ weekly: boolean }>(
    q,
    `select coalesce(extract(dow from now() at time zone timezone) = weekly_count_dow, false) as weekly from location where id = $1`,
    [locationId],
  );
  return r[0]?.weekly ?? false;
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
export type OrderSheetLine = {
  supplierItemId: string;
  supplierId: string;
  itemId: string;
  itemName: string;
  description: string;
  packDescription: string | null;
  unitsPerPack: number;
  pricedBy: "pack" | "weight";
  lastPrice: number | null;
  baseUnit: string | null;
  par: number | null;
  onHand: number;
  onOrder: number;
  counted: boolean;
  /** Packs needed to bring on hand + on order back up to par. 0 when at or above par, or no par set. */
  suggested: number;
};

export function suggestPacks(par: number | null, onHand: number, onOrder: number, unitsPerPack: number): number {
  if (par == null || !(unitsPerPack > 0)) return 0;
  const short = par - onHand - onOrder;
  return short > 0 ? Math.ceil(short / unitsPerPack - 1e-9) : 0;
}

/** What a pack costs: the price itself, or price per lb x lb per pack for catch-weight products. */
export function packCost(line: { pricedBy: "pack" | "weight"; lastPrice: number | null; unitsPerPack: number }): number {
  if (line.lastPrice == null) return 0;
  return line.pricedBy === "weight" ? line.lastPrice * line.unitsPerPack : line.lastPrice;
}

/** One supplier's products with stock levels, or every active supplier's when supplierId is null. */
export async function getOrderSheet(q: Queryable, locationId: string, supplierId: string | null): Promise<OrderSheetLine[]> {
  const lines = await rows<Omit<OrderSheetLine, "suggested">>(
    q,
    `${STOCK_CTE}
     select si.id as "supplierItemId", si.supplier_id as "supplierId", i.id as "itemId", i.name as "itemName", si.description, si.pack_description as "packDescription",
            si.units_per_pack::float8 as "unitsPerPack", si.priced_by::text as "pricedBy", si.last_price::float8 as "lastPrice",
            (select u.unit from item_unit u where u.item_id = i.id and u.position = 1) as "baseUnit",
            i.par::float8 as par, s.on_hand as "onHand", s.on_order as "onOrder", s.counted
     from supplier_item si
     join item i on i.id = si.item_id and i.active
     join stock s on s.item_id = i.id
     where si.location_id = $1 and ($2::uuid is null or si.supplier_id = $2) and si.active
     order by i.name, si.description`,
    [locationId, supplierId],
  );
  return lines.map((l) => ({ ...l, suggested: suggestPacks(l.par, l.onHand, l.onOrder, l.unitsPerPack) }));
}

export type OrderWarnings = { pastCutoff: boolean; notAnOrderDay: boolean };

/** Is it past today's cutoff, or not one of this supplier's order days (in the site's time zone)? */
export async function getOrderWarnings(q: Queryable, locationId: string, supplierId: string): Promise<OrderWarnings> {
  const res = await rows<OrderWarnings>(
    q,
    `select coalesce((now() at time zone l.timezone)::time > s.cutoff_time, false) as "pastCutoff",
            (cardinality(s.order_days) > 0
             and not (extract(dow from now() at time zone l.timezone)::smallint = any (s.order_days))) as "notAnOrderDay"
     from supplier s join location l on l.id = s.location_id
     where s.location_id = $1 and s.id = $2`,
    [locationId, supplierId],
  );
  return res[0] ?? { pastCutoff: false, notAnOrderDay: false };
}

export type OrderStatus = "draft" | "pending_approval" | "approved" | "sent" | "received" | "cancelled";
export const STATUS_LABEL: Record<OrderStatus, string> = {
  draft: "Draft",
  pending_approval: "Waiting for approval",
  approved: "Ready to send",
  sent: "Sent",
  received: "Received",
  cancelled: "Cancelled",
};

/** Creates an order. If the site requires approval and the person is not a manager, it waits for one. */
export async function createOrder(
  q: Queryable,
  locationId: string,
  input: {
    supplierId: string;
    lines: { supplierItemId: string; qty: number }[];
    expectedDate?: string | null;
    notes?: string | null;
  },
): Promise<{ id: string; status: OrderStatus }> {
  const lines = input.lines.filter((l) => isUuid(l.supplierItemId) && l.qty > 0);
  if (!isUuid(input.supplierId) || lines.length === 0) throw new UserError("Add at least one item to the order.");
  if (input.expectedDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.expectedDate)) throw new UserError("Delivery date is not valid.");

  const order = (
    await rows<{ id: string; status: OrderStatus }>(
      q,
      `with rule as (
         select (l.order_approval = 'manager'
                 and not app.has_role(l.id, '{manager,admin}'::public.app_role[])) as needs_approval
         from location l where l.id = $1
       )
       insert into purchase_order (location_id, supplier_id, status, expected_delivery_date, notes, created_by, approved_by, approved_at)
       select $1, $2,
              case when rule.needs_approval then 'pending_approval' else 'approved' end::public.order_status,
              $3::date, $4, (select auth.uid()),
              case when rule.needs_approval then null else (select auth.uid()) end,
              case when rule.needs_approval then null else now() end
       from rule
       returning id, status::text as status`,
      [locationId, input.supplierId, input.expectedDate || null, input.notes?.trim() || null],
    )
  )[0];
  if (!order) throw new UserError("The order could not be created.");

  let added = 0;
  for (const line of lines) {
    const res = await q.query(
      `insert into purchase_order_line (location_id, purchase_order_id, supplier_item_id, qty_ordered, unit_price)
       select $1, $2, si.id, $4, si.last_price
       from supplier_item si where si.id = $3 and si.location_id = $1 and si.supplier_id = $5
       returning id`,
      [locationId, order.id, line.supplierItemId, line.qty, input.supplierId],
    );
    added += res.rows.length;
  }
  if (added === 0) throw new UserError("None of those items belong to this supplier.");
  return order;
}

/**
 * Change the amounts on an order that has not gone to the supplier yet (waiting for approval, or
 * approved but not sent). An amount of 0 removes the line; at least one line must stay. If the
 * location needs a manager's approval and the person changing it is not one, the order goes back
 * to waiting for approval.
 */
export function updateOrderLines(q: Queryable, locationId: string, orderId: string, lines: { lineId: string; qty: number }[]): Promise<OrderStatus> {
  return editOrder(q, locationId, orderId, { lines });
}

export type OrderEdit = {
  /** New amounts for lines already on the order, in packs. 0 takes the line off. */
  lines?: { lineId: string; qty: number }[];
  /** Products of the same supplier to put on the order. One already on it has its amount replaced. */
  add?: { supplierItemId: string; qty: number }[];
  /** Left out means leave as is; null or "" clears it. */
  expectedDate?: string | null;
  notes?: string | null;
};

/**
 * Change an order that has not gone to the supplier yet: amounts, items on and off, the delivery
 * date and the note. Where a manager must approve orders, a buyer's change sends it back for approval.
 */
export async function editOrder(q: Queryable, locationId: string, orderId: string, edit: OrderEdit): Promise<OrderStatus> {
  const lines = edit.lines ?? [];
  if (!isUuid(orderId)) throw new UserError("Order not found.");
  if (edit.expectedDate && !/^\d{4}-\d{2}-\d{2}$/.test(edit.expectedDate)) throw new UserError("Delivery date is not valid.");
  const order = (
    await rows<{ status: OrderStatus; supplierId: string }>(q, `select status::text as status, supplier_id as "supplierId" from purchase_order where id = $2 and location_id = $1 for update`, [locationId, orderId])
  )[0];
  if (!order) throw new UserError("Order not found.");
  if (order.status !== "pending_approval" && order.status !== "approved") {
    throw new UserError("This order has already gone to the supplier, so it cannot be changed here. Cancel it and make a new one.");
  }
  const wanted = lines.filter((l) => isUuid(l.lineId) && Number.isFinite(l.qty) && l.qty >= 0 && l.qty < 1e6);
  const adding = (edit.add ?? []).filter((l) => isUuid(l.supplierItemId) && Number.isFinite(l.qty) && l.qty > 0 && l.qty < 1e6);
  const current = await rows<{ id: string; supplierItemId: string }>(q, `select id, supplier_item_id as "supplierItemId" from purchase_order_line where purchase_order_id = $1 and location_id = $2`, [orderId, locationId]);
  const byId = new Map(wanted.map((l) => [l.lineId, l.qty]));
  // A product that is already on the order is changed in place, never listed twice.
  const onOrder = new Map(current.map((l) => [l.supplierItemId, l.id]));
  for (const a of adding) if (onOrder.has(a.supplierItemId)) byId.set(onOrder.get(a.supplierItemId)!, a.qty);
  const fresh = adding.filter((a) => !onOrder.has(a.supplierItemId));
  const kept = current.filter((l) => (byId.get(l.id) ?? 1) > 0);
  if (kept.length === 0 && fresh.length === 0) throw new UserError("An order needs at least one item. Cancel the order instead.");
  let changed = 0;
  for (const a of fresh) {
    const res = await q.query(
      `insert into purchase_order_line (location_id, purchase_order_id, supplier_item_id, qty_ordered, unit_price)
       select $1, $2, si.id, $4, si.last_price from supplier_item si
       where si.id = $3 and si.location_id = $1 and si.supplier_id = $5 and si.active returning id`,
      [locationId, orderId, a.supplierItemId, a.qty, order.supplierId],
    );
    if (res.rows.length === 0) throw new UserError("One of those products does not belong to this supplier.");
    changed += 1;
  }
  if (edit.expectedDate !== undefined || edit.notes !== undefined) {
    const res = await q.query(
      `update purchase_order set
         expected_delivery_date = case when $3::boolean then $4::date else expected_delivery_date end,
         notes = case when $5::boolean then $6 else notes end
       where id = $2 and location_id = $1
         and (($3::boolean and expected_delivery_date is distinct from $4::date) or ($5::boolean and notes is distinct from $6))
       returning id`,
      [locationId, orderId, edit.expectedDate !== undefined, edit.expectedDate || null, edit.notes !== undefined, edit.notes?.trim() || null],
    );
    changed += res.rows.length;
  }
  for (const l of current) {
    const qty = byId.get(l.id);
    if (qty == null) continue;
    const res =
      qty === 0
        ? await q.query(`delete from purchase_order_line where id = $1 and purchase_order_id = $2 returning id`, [l.id, orderId])
        : await q.query(`update purchase_order_line set qty_ordered = $3 where id = $1 and purchase_order_id = $2 and qty_ordered <> $3 returning id`, [l.id, orderId, qty]);
    changed += res.rows.length;
  }
  if (changed === 0) return order.status;
  const next = (
    await rows<{ status: OrderStatus }>(
      q,
      `update purchase_order po
       set status = case when l.order_approval = 'manager' and not app.has_role(l.id, '{manager,admin}'::public.app_role[])
                         then 'pending_approval' else po.status end,
           approved_by = case when l.order_approval = 'manager' and not app.has_role(l.id, '{manager,admin}'::public.app_role[]) then null else po.approved_by end,
           approved_at = case when l.order_approval = 'manager' and not app.has_role(l.id, '{manager,admin}'::public.app_role[]) then null else po.approved_at end
       from location l where l.id = po.location_id and po.id = $2 and po.location_id = $1
       returning po.status::text as status`,
      [locationId, orderId],
    )
  )[0];
  if (!next) throw new UserError("Only a buyer, manager or admin can change an order.");
  return next.status;
}

export async function approveOrder(q: Queryable, locationId: string, orderId: string): Promise<boolean> {
  const res = await q.query(
    `update purchase_order set status = 'approved', approved_by = (select auth.uid()), approved_at = now()
     where id = $2 and location_id = $1 and status = 'pending_approval'
       and app.has_role(location_id, '{manager,admin}'::public.app_role[])
     returning id`,
    [locationId, orderId],
  );
  return res.rows.length > 0;
}

export async function markOrderSent(q: Queryable, locationId: string, orderId: string, via: "email" | "sms", messageId: string | null = null): Promise<boolean> {
  const res = await q.query(
    `update purchase_order set status = 'sent', sent_at = now(), sent_via = $3::public.order_method, sent_message_id = $4
     where id = $2 and location_id = $1 and status = 'approved' returning id`,
    [locationId, orderId, via, messageId],
  );
  return res.rows.length > 0;
}

export async function cancelOrder(q: Queryable, locationId: string, orderId: string): Promise<boolean> {
  const res = await q.query(
    `update purchase_order set status = 'cancelled'
     where id = $2 and location_id = $1 and status in ('draft', 'pending_approval', 'approved', 'sent') returning id`,
    [locationId, orderId],
  );
  return res.rows.length > 0;
}

export type OrderRow = {
  id: string;
  /** The secret part of the link the supplier opens. */
  trackingToken: string;
  /** When the supplier's link was first opened, if it has been. */
  openedAt: string | null;
  /** When the supplier pressed Confirm on their link, if they have. */
  confirmedAt: string | null;
  /** How it was sent, once it has been. */
  sentVia: "email" | "sms" | null;
  supplierId: string;
  supplierName: string;
  status: OrderStatus;
  createdAt: string;
  expectedDate: string | null;
  /** The same date as YYYY-MM-DD, for a date box. */
  expectedIso: string | null;
  isLate: boolean;
  isToday: boolean;
  lineCount: number;
  total: number;
};

const ORDER_ROW = `po.id, po.tracking_token as "trackingToken",
  to_char(po.opened_at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "openedAt",
  to_char(po.confirmed_at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "confirmedAt", po.sent_via::text as "sentVia", po.supplier_id as "supplierId", sp.name as "supplierName", po.status::text as status,
  to_char(po.created_at at time zone l.timezone, 'Mon FMDD') as "createdAt",
  to_char(po.expected_delivery_date, 'Dy Mon FMDD') as "expectedDate", to_char(po.expected_delivery_date, 'YYYY-MM-DD') as "expectedIso",
  (po.status in ('approved', 'sent') and po.expected_delivery_date < (now() at time zone l.timezone)::date) as "isLate",
  coalesce(po.expected_delivery_date = (now() at time zone l.timezone)::date, false) as "isToday",
  (select count(*)::int from purchase_order_line pl where pl.purchase_order_id = po.id) as "lineCount",
  coalesce((select sum(pl.qty_ordered * case when si.priced_by = 'weight' then coalesce(pl.unit_price, 0) * si.units_per_pack
                                             else coalesce(pl.unit_price, 0) end)
            from purchase_order_line pl join supplier_item si on si.id = pl.supplier_item_id
            where pl.purchase_order_id = po.id), 0)::float8 as total`;
const ORDER_FROM = `from purchase_order po join supplier sp on sp.id = po.supplier_id join location l on l.id = po.location_id`;

export function listOrders(q: Queryable, locationId: string, onlyOpen = false): Promise<OrderRow[]> {
  return rows<OrderRow>(
    q,
    `select ${ORDER_ROW} ${ORDER_FROM}
     where po.location_id = $1 ${onlyOpen ? `and po.status in ('approved', 'sent')` : ""}
     order by (po.status in ('pending_approval', 'approved', 'sent')) desc, po.expected_delivery_date nulls last, po.created_at desc
     limit 100`,
    [locationId],
  );
}

/** A supplier's most recent orders, newest first. */
export function listSupplierOrders(q: Queryable, locationId: string, supplierId: string, limit = 8): Promise<OrderRow[]> {
  return rows<OrderRow>(
    q,
    `select ${ORDER_ROW} ${ORDER_FROM}
     where po.location_id = $1 and po.supplier_id = $2 and po.status <> 'cancelled'
     order by po.created_at desc limit $3`,
    [locationId, supplierId, Math.min(Math.max(Math.trunc(limit), 1), 50)],
  );
}

export type SupplierMoney = { spend30: number; invoices30: number; lastInvoice: string | null; openCredits: number; openCreditAmount: number };

/** What was billed by this supplier in the last 30 days and what they still owe in credits. Empty for people who cannot see invoices. */
export async function getSupplierMoney(q: Queryable, locationId: string, supplierId: string): Promise<SupplierMoney> {
  const res = await rows<SupplierMoney>(
    q,
    `select
       coalesce((select sum(i.total) from invoice i where i.location_id = $1 and i.supplier_id = $2 and i.status = 'posted'
                  and coalesce(i.invoice_date, i.posted_at::date) >= current_date - 29), 0)::float8 as "spend30",
       (select count(*)::int from invoice i where i.location_id = $1 and i.supplier_id = $2 and i.status = 'posted'
          and coalesce(i.invoice_date, i.posted_at::date) >= current_date - 29) as "invoices30",
       (select to_char(max(coalesce(i.invoice_date, i.posted_at::date)), 'Mon FMDD') from invoice i
         where i.location_id = $1 and i.supplier_id = $2 and i.status = 'posted') as "lastInvoice",
       (select count(*)::int from credit c where c.location_id = $1 and c.supplier_id = $2 and c.status in ('open', 'requested')) as "openCredits",
       coalesce((select sum(c.amount) from credit c where c.location_id = $1 and c.supplier_id = $2 and c.status in ('open', 'requested')), 0)::float8 as "openCreditAmount"`,
    [locationId, supplierId],
  );
  return res[0];
}

export type OrderLine = {
  id: string;
  supplierItemId: string;
  itemName: string;
  description: string;
  code: string | null;
  packDescription: string | null;
  qty: number;
  unitPrice: number | null;
  lineTotal: number;
  isCatchWeight: boolean;
  requiresTemperature: boolean;
};
export type OrderDetail = OrderRow & {
  notes: string | null;
  supplierEmail: string | null;
  supplierPhone: string | null;
  supplierMinimum: number | null;
  lines: OrderLine[];
};

export async function getOrder(q: Queryable, locationId: string, orderId: string): Promise<OrderDetail | null> {
  if (!isUuid(orderId)) return null;
  const head = (
    await rows<Omit<OrderDetail, "lines">>(
      q,
      `select ${ORDER_ROW}, po.notes, sp.email as "supplierEmail", sp.phone as "supplierPhone",
              sp.minimum_order::float8 as "supplierMinimum"
       ${ORDER_FROM} where po.location_id = $1 and po.id = $2`,
      [locationId, orderId],
    )
  )[0];
  if (!head) return null;
  const lines = await rows<OrderLine>(
    q,
    `select pl.id, si.id as "supplierItemId", i.name as "itemName", si.description, si.supplier_code as code,
            si.pack_description as "packDescription", pl.qty_ordered::float8 as qty, pl.unit_price::float8 as "unitPrice",
            (pl.qty_ordered * case when si.priced_by = 'weight' then coalesce(pl.unit_price, 0) * si.units_per_pack
                                   else coalesce(pl.unit_price, 0) end)::float8 as "lineTotal",
            (i.is_catch_weight or si.priced_by = 'weight') as "isCatchWeight",
            i.requires_temperature as "requiresTemperature"
     from purchase_order_line pl
     join supplier_item si on si.id = pl.supplier_item_id
     join item i on i.id = si.item_id
     where pl.purchase_order_id = $1
     order by i.name, si.description`,
    [orderId],
  );
  return { ...head, lines };
}

export type SupplierOrderView = {
  siteName: string;
  supplierName: string;
  status: OrderStatus;
  expectedDate: string | null;
  notes: string | null;
  /** The supplier has pressed Confirm. */
  confirmed: boolean;
  lines: { description: string; code: string | null; packDescription: string | null; qty: number }[];
};

/**
 * What a supplier sees when they open the link in an order message: the order, with no prices and
 * nothing else about the site. The long random token in the link is the only key, so this runs
 * with the server's own access (asServer) and must never return more than this.
 * The first open of a sent order is recorded, so the buyer can see the supplier has looked at it.
 */
export async function openSupplierOrder(q: Queryable, token: string): Promise<SupplierOrderView | null> {
  if (!isUuid(token)) return null;
  const head = (
    await rows<Omit<SupplierOrderView, "lines"> & { id: string }>(
      q,
      `select po.id, l.name as "siteName", sp.name as "supplierName", po.status::text as status,
              to_char(po.expected_delivery_date, 'Dy Mon FMDD') as "expectedDate", po.notes,
              (po.confirmed_at is not null) as confirmed
       from purchase_order po join supplier sp on sp.id = po.supplier_id join location l on l.id = po.location_id
       where po.tracking_token = $1 and po.status in ('approved', 'sent', 'received', 'cancelled')`,
      [token],
    )
  )[0];
  if (!head) return null;
  await q.query(`update purchase_order set opened_at = now() where id = $1 and status = 'sent' and opened_at is null`, [head.id]);
  const lines = await rows<SupplierOrderView["lines"][number]>(
    q,
    `select si.description, si.supplier_code as code, si.pack_description as "packDescription", pl.qty_ordered::float8 as qty
     from purchase_order_line pl join supplier_item si on si.id = pl.supplier_item_id
     where pl.purchase_order_id = $1 order by si.description`,
    [head.id],
  );
  const { id: _id, ...view } = head;
  void _id;
  return { ...view, lines };
}

/**
 * The supplier pressed Confirm on their link. Only a sent order can be confirmed, and only once.
 * Like opening the link, the token is the only key, so this runs with the server's own access.
 */
export async function confirmSupplierOrder(q: Queryable, token: string): Promise<boolean> {
  if (!isUuid(token)) return false;
  const res = await q.query(
    `update purchase_order set confirmed_at = now(), opened_at = coalesce(opened_at, now())
     where tracking_token = $1 and status = 'sent' and confirmed_at is null returning id`,
    [token],
  );
  return res.rows.length > 0;
}

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------
export type ReceiveSheetLine = {
  supplierItemId: string;
  orderLineId: string | null;
  itemName: string;
  description: string;
  packDescription: string | null;
  qtyOrdered: number | null;
  isCatchWeight: boolean;
  requiresTemperature: boolean;
};

/** Every product this supplier sells us, for receiving a delivery that has no order. */
export function getSupplierReceiveSheet(q: Queryable, locationId: string, supplierId: string): Promise<ReceiveSheetLine[]> {
  return rows<ReceiveSheetLine>(
    q,
    `select si.id as "supplierItemId", null::uuid as "orderLineId", i.name as "itemName", si.description,
            si.pack_description as "packDescription", null::float8 as "qtyOrdered",
            (i.is_catch_weight or si.priced_by = 'weight') as "isCatchWeight",
            i.requires_temperature as "requiresTemperature"
     from supplier_item si join item i on i.id = si.item_id
     where si.location_id = $1 and si.supplier_id = $2 and si.active and i.active
     order by i.name, si.description`,
    [locationId, supplierId],
  );
}

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
export const MAX_PHOTOS = 12;
/** A photo taken at the door. lineKey is the line it shows (order line id, or supplier item id); null is the driver's paperwork. */
export type ReceiptPhotoInput = { lineKey: string | null; contentType: string; bytes: Buffer };

/** True when the bytes really are the kind of picture they claim to be. */
export function isPhoto(bytes: Buffer, contentType: string): boolean {
  if (contentType === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8;
  if (contentType === "image/png") return bytes.subarray(1, 4).toString("latin1") === "PNG";
  if (contentType === "image/webp") return bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
  return false;
}

export type ReceiveLineInput = {
  supplierItemId: string;
  orderLineId?: string | null;
  qtyReceived: number | null;
  weightLb?: number | null;
  temperatureF?: number | null;
  problem?: Problem | null;
  note?: string | null;
};

/**
 * Record a delivery. Stock goes up, the order closes, refused lines become credits and a shortage
 * alerts the buyer (those last three are done by the database; see the receiving_rules migration).
 */
export async function submitReceipt(
  q: Queryable,
  locationId: string,
  input: {
    supplierId: string;
    orderId?: string | null;
    userId: string;
    receiverName: string;
    lines: ReceiveLineInput[];
    photos?: ReceiptPhotoInput[];
    /** A one-time id from the form, so the same delivery sent twice (a double tap) is stored once. */
    clientId?: string | null;
  },
): Promise<string> {
  const receiverName = input.receiverName.trim();
  if (!receiverName) throw new UserError("Enter the name of the person receiving the delivery.");
  if (!isUuid(input.supplierId)) throw new UserError("Supplier not found.");
  const photos = input.photos ?? [];
  if (photos.length > MAX_PHOTOS) throw new UserError(`That is too many photos (${MAX_PHOTOS} at most).`);
  for (const p of photos) {
    if (p.bytes.length > MAX_PHOTO_BYTES) throw new UserError("A photo is too big. Take it again at a lower quality.");
    if (!isPhoto(p.bytes, p.contentType)) throw new UserError("A photo could not be used. Take it again, or choose a JPG or PNG picture.");
  }

  const clientId = isUuid(input.clientId) ? input.clientId : null;
  if (clientId) {
    const sent = await rows<{ id: string }>(q, `select id from receipt where location_id = $1 and client_id = $2`, [locationId, clientId]);
    if (sent[0]) return sent[0].id;
  }

  let expected: ReceiveSheetLine[];
  // With an order: the supplier's other products, in case something came that was not ordered.
  let extras: ReceiveSheetLine[] = [];
  if (input.orderId) {
    // One receiver at a time per order: a second submit waits here, then sees the order is closed.
    if (isUuid(input.orderId)) await q.query(`select pg_advisory_xact_lock(hashtext($1))`, [input.orderId]);
    const order = await getOrder(q, locationId, input.orderId);
    if (!order || order.supplierId !== input.supplierId) throw new UserError("Order not found.");
    if (order.status !== "approved" && order.status !== "sent") {
      throw new UserError("This order has already been received or was cancelled.");
    }
    expected = order.lines.map((l) => ({
      supplierItemId: l.supplierItemId,
      orderLineId: l.id,
      itemName: l.itemName,
      description: l.description,
      packDescription: l.packDescription,
      qtyOrdered: l.qty,
      isCatchWeight: l.isCatchWeight,
      requiresTemperature: l.requiresTemperature,
    }));
    const ordered = new Set(expected.map((l) => l.supplierItemId));
    extras = (await getSupplierReceiveSheet(q, locationId, input.supplierId)).filter((l) => !ordered.has(l.supplierItemId));
  } else {
    expected = await getSupplierReceiveSheet(q, locationId, input.supplierId);
  }

  const keyOf = (l: { supplierItemId: string; orderLineId?: string | null }) => l.orderLineId ?? l.supplierItemId;
  const given = new Map(input.lines.map((l) => [keyOf(l), l]));
  const toSave: (ReceiveLineInput & { qtyOrdered: number | null; qty: number; refused: number | null })[] = [];

  for (const exp of [...expected, ...extras]) {
    const line = given.get(keyOf(exp));
    const problem = line?.problem && PROBLEMS.includes(line.problem) ? line.problem : null;
    // An ordered line is always recorded and needs an amount (0 if none came): a blank is not
    // taken to mean "all arrived". Anything not ordered is recorded only if it was delivered or flagged.
    const wasOrdered = exp.orderLineId != null;
    if (!wasOrdered && !(line && ((line.qtyReceived ?? 0) > 0 || problem))) continue;
    const refused = problem === "refused" ? (line?.qtyReceived ?? exp.qtyOrdered ?? null) : null;
    if (problem === "refused" && !(refused != null && refused > 0)) throw new UserError(`${exp.itemName}: enter how many were refused.`);
    if (wasOrdered && problem !== "refused" && line?.qtyReceived == null) {
      throw new UserError(`${exp.itemName}: enter how many arrived (0 if none came).`);
    }
    const qty = problem === "refused" ? 0 : (line?.qtyReceived ?? 0);
    if (qty < 0) throw new UserError(`${exp.itemName}: the amount received cannot be negative.`);
    if (qty > 0 && exp.isCatchWeight && !((line?.weightLb ?? 0) > 0)) {
      throw new UserError(`${exp.itemName}: enter the actual weight in lb.`);
    }
    if (qty > 0 && exp.requiresTemperature && line?.temperatureF == null) {
      throw new UserError(`${exp.itemName}: enter the temperature.`);
    }
    toSave.push({
      supplierItemId: exp.supplierItemId,
      orderLineId: exp.orderLineId,
      qtyOrdered: exp.qtyOrdered,
      qty,
      refused,
      qtyReceived: qty,
      weightLb: qty > 0 ? (line?.weightLb ?? null) : null,
      temperatureF: line?.temperatureF ?? null,
      problem,
      note: line?.note?.trim() || null,
    });
  }
  if (toSave.length === 0) throw new UserError("Enter what was delivered.");

  const receipt = (
    await rows<{ id: string }>(
      q,
      `insert into receipt (location_id, supplier_id, purchase_order_id, status, received_by, receiver_name, client_id)
       values ($1, $2, $3, 'draft', $4, $5, $6) returning id`,
      [locationId, input.supplierId, input.orderId || null, input.userId, receiverName, clientId],
    )
  )[0];
  const lineIds = new Map<string, string>();
  for (const line of toSave) {
    const saved = await rows<{ id: string }>(
      q,
      `insert into receipt_line (location_id, receipt_id, supplier_item_id, purchase_order_line_id, qty_ordered, qty_received,
                                 actual_weight_lb, temperature_f, problem, note, unit_price, qty_refused)
       select $1, $2, si.id, $4, $5, $6, $7, $8, $9::public.receipt_problem, $10, si.last_price, $11
       from supplier_item si where si.id = $3 and si.location_id = $1 returning id`,
      [
        locationId,
        receipt.id,
        line.supplierItemId,
        line.orderLineId ?? null,
        line.qtyOrdered,
        line.qty,
        line.weightLb ?? null,
        line.temperatureF ?? null,
        line.problem ?? null,
        line.note ?? null,
        line.refused,
      ],
    );
    if (saved[0]) lineIds.set(keyOf(line), saved[0].id);
  }
  for (const p of photos) {
    const lineId = p.lineKey ? lineIds.get(p.lineKey) : null;
    if (p.lineKey && !lineId) continue; // a photo for a line that was not recorded
    await q.query(
      `insert into receipt_photo (location_id, receipt_id, receipt_line_id, content_type, bytes) values ($1, $2, $3, $4, $5)`,
      [locationId, receipt.id, lineId ?? null, p.contentType, p.bytes],
    );
  }
  try {
    await q.query(`update receipt set status = 'submitted', received_at = now() where id = $1`, [receipt.id]);
  } catch (err) {
    // The database allows one submitted receipt per order.
    if ((err as { code?: string }).code === "23505") throw new UserError("This order has already been received.");
    throw err;
  }
  return receipt.id;
}

export type ReceiptRow = {
  id: string;
  supplierName: string;
  receivedAt: string;
  receiverName: string | null;
  lineCount: number;
  problemCount: number;
  photoCount: number;
};

export function listReceipts(q: Queryable, locationId: string): Promise<ReceiptRow[]> {
  return rows<ReceiptRow>(
    q,
    `select r.id, sp.name as "supplierName",
            to_char(r.received_at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "receivedAt",
            r.receiver_name as "receiverName",
            (select count(*)::int from receipt_line rl where rl.receipt_id = r.id) as "lineCount",
            (select count(*)::int from receipt_line rl where rl.receipt_id = r.id and rl.problem is not null) as "problemCount",
            (select count(*)::int from receipt_photo p where p.receipt_id = r.id) as "photoCount"
     from receipt r join supplier sp on sp.id = r.supplier_id join location l on l.id = r.location_id
     where r.location_id = $1 and r.status = 'submitted'
     order by r.received_at desc limit 30`,
    [locationId],
  );
}

export type ReceiptDetail = {
  id: string;
  supplierName: string;
  receivedAt: string;
  receiverName: string | null;
  paperworkPhotoIds: string[];
  lines: {
    id: string;
    itemName: string;
    description: string;
    qtyOrdered: number | null;
    qtyReceived: number;
    weightLb: number | null;
    temperatureF: number | null;
    problem: Problem | null;
    note: string | null;
    photoIds: string[];
  }[];
};

/** One received delivery: what came in, any problems, and the photos taken at the door. */
export async function getReceipt(q: Queryable, locationId: string, receiptId: string): Promise<ReceiptDetail | null> {
  if (!isUuid(receiptId)) return null;
  const head = (
    await rows<Omit<ReceiptDetail, "lines">>(
      q,
      `select r.id, sp.name as "supplierName",
              to_char(r.received_at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "receivedAt", r.receiver_name as "receiverName",
              coalesce((select json_agg(p.id order by p.created_at) from receipt_photo p
                         where p.receipt_id = r.id and p.receipt_line_id is null), '[]'::json) as "paperworkPhotoIds"
       from receipt r join supplier sp on sp.id = r.supplier_id join location l on l.id = r.location_id
       where r.location_id = $1 and r.id = $2 and r.status = 'submitted'`,
      [locationId, receiptId],
    )
  )[0];
  if (!head) return null;
  const lines = await rows<ReceiptDetail["lines"][number]>(
    q,
    `select rl.id, i.name as "itemName", si.description, rl.qty_ordered::float8 as "qtyOrdered", rl.qty_received::float8 as "qtyReceived",
            rl.actual_weight_lb::float8 as "weightLb", rl.temperature_f::float8 as "temperatureF", rl.problem::text as problem, rl.note,
            coalesce((select json_agg(p.id order by p.created_at) from receipt_photo p where p.receipt_line_id = rl.id), '[]'::json) as "photoIds"
     from receipt_line rl join supplier_item si on si.id = rl.supplier_item_id join item i on i.id = si.item_id
     where rl.receipt_id = $1 order by i.name`,
    [receiptId],
  );
  return { ...head, lines };
}

export async function getReceiptPhoto(q: Queryable, locationId: string, photoId: string): Promise<{ contentType: string; bytes: Buffer } | null> {
  if (!isUuid(photoId)) return null;
  const p = (
    await rows<{ contentType: string; bytes: Buffer | Uint8Array }>(
      q,
      `select content_type as "contentType", bytes from receipt_photo where location_id = $1 and id = $2`,
      [locationId, photoId],
    )
  )[0];
  return p ? { contentType: p.contentType, bytes: Buffer.from(p.bytes) } : null;
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
export type SiteSummary = {
  items: number;
  belowPar: number;
  suppliers: number;
  areas: number;
  areasCountedToday: number;
  ordersWaitingApproval: number;
  deliveriesExpected: number;
  deliveriesLate: number;
  openCredits: number;
};

export async function getSiteSummary(q: Queryable, locationId: string): Promise<SiteSummary> {
  const res = await rows<SiteSummary>(
    q,
    `${STOCK_CTE}
     select
       (select count(*)::int from item i where i.location_id = $1 and i.active) as items,
       (select count(*)::int from item i join stock s on s.item_id = i.id
         where i.active and i.par is not null and s.counted and s.on_hand + s.on_order < i.par) as "belowPar",
       (select count(*)::int from supplier s where s.location_id = $1 and s.active) as suppliers,
       (select count(*)::int from storage_area a where a.location_id = $1 and a.active) as areas,
       (select count(distinct c.storage_area_id)::int from stock_count c join location l on l.id = c.location_id
         where c.location_id = $1 and c.status in ('submitted', 'locked')
           and c.count_date = (now() at time zone l.timezone)::date) as "areasCountedToday",
       (select count(*)::int from purchase_order po where po.location_id = $1 and po.status = 'pending_approval') as "ordersWaitingApproval",
       (select count(*)::int from purchase_order po where po.location_id = $1 and po.status in ('approved', 'sent')) as "deliveriesExpected",
       (select count(*)::int from purchase_order po join location l on l.id = po.location_id
         where po.location_id = $1 and po.status in ('approved', 'sent')
           and po.expected_delivery_date < (now() at time zone l.timezone)::date) as "deliveriesLate",
       (select count(*)::int from credit c where c.location_id = $1 and c.status = 'open') as "openCredits"`,
    [locationId],
  );
  return res[0];
}

// ---- Catalog import ---------------------------------------------------------------------

export type ImportSummary = {
  itemsAdded: number;
  itemsKept: number;
  suppliersAdded: number;
  productsAdded: number;
  productsUpdated: number;
  /** Count units the file used that were added to the location's list. */
  unitsAdded?: string[];
  areasAdded?: number;
  /** Items given an opening count from the file's on-hand column. */
  openingCounts?: number;
  /** Things a person must look at: a product code two items share, an area that could not be made. */
  notes?: string[];
};

/**
 * Adds a checked spreadsheet to the catalog. Items and suppliers are found by name and never
 * overwritten; a new item starts as "not reviewed", so it cannot feed plate costs until a person
 * has looked at it. A supplier's product is found by its code (or description) and updated, with
 * a changed price added to the price history. Runs as the signed-in person, all or nothing.
 */
export async function importCatalog(q: Queryable, locationId: string, input: import("./catalog/import").ImportRow[]): Promise<ImportSummary> {
  const summary: ImportSummary = { itemsAdded: 0, itemsKept: 0, suppliersAdded: 0, productsAdded: 0, productsUpdated: 0 };
  const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const items = new Map((await rows<{ id: string; name: string }>(q, `select id, name from item where location_id = $1`, [locationId])).map((i) => [key(i.name), i.id]));
  const suppliers = new Map((await rows<{ id: string; name: string }>(q, `select id, name from supplier where location_id = $1`, [locationId])).map((s) => [key(s.name), s.id]));
  const products = await rows<{ id: string; supplierId: string; itemId: string; code: string | null; description: string }>(
    q,
    `select id, supplier_id as "supplierId", item_id as "itemId", supplier_code_normalized as code, description from supplier_item where location_id = $1`,
    [locationId],
  );
  const seenItems = new Set<string>();
  const notes: string[] = [];

  // Check the units up front, so a spreadsheet with an unknown unit is refused whole, not half imported.
  const allowedUnits = new Set(await listCountUnits(q, locationId));
  const unknownUnits = [...new Set(input.filter((r) => !items.has(key(r.item))).map((r) => r.unit.trim().toLowerCase()).filter((u) => !allowedUnits.has(u)))];
  // An admin's import adds the new units to the location's list. Anyone else is told to ask.
  const addedUnits =
    unknownUnits.length && unknownUnits.every((u) => /^[a-z0-9#][a-z0-9 .#-]{0,19}$/.test(u)) && allowedUnits.size + unknownUnits.length <= 40
      ? (await q.query(`update location set count_units = count_units || $2::text[] where id = $1 returning id`, [locationId, unknownUnits])).rows.length > 0
      : false;
  if (addedUnits) summary.unitsAdded = unknownUnits;
  if (unknownUnits.length && !addedUnits) {
    throw new UserError(`These count units are not on this location's list: ${unknownUnits.join(", ")}. Change them in the spreadsheet, or ask an admin to add them in Settings.`);
  }

  for (const row of input) {
    let itemId = items.get(key(row.item));
    if (!itemId) {
      const created = await saveItem(q, locationId, {
        name: row.item,
        costGroup: row.costGroup,
        category: row.category,
        par: row.par,
        min: row.min,
        reviewed: false,
        units: [{ unit: row.unit, factor: 1 }],
        areaIds: [],
      });
      if (!created) throw new UserError("Only a buyer, manager or admin can import the catalog.");
      itemId = created;
      items.set(key(row.item), itemId);
      seenItems.add(itemId);
      summary.itemsAdded += 1;
    } else if (!seenItems.has(itemId)) {
      seenItems.add(itemId);
      summary.itemsKept += 1;
    }
    if (!row.supplier || row.unitsPerPack == null) continue;

    let supplierId = suppliers.get(key(row.supplier));
    if (!supplierId) {
      const created = await saveSupplier(q, locationId, { name: row.supplier, active: true });
      if (!created) throw new UserError("Only a buyer, manager or admin can import the catalog.");
      supplierId = created;
      suppliers.set(key(row.supplier), supplierId);
      summary.suppliersAdded += 1;
    }
    const code = normalizeSupplierCode(row.code);
    const description = row.description ?? row.item;
    let existing = products.find(
      (p) => p.supplierId === supplierId && (code ? p.code === code : p.itemId === itemId && key(p.description) === key(description)),
    );
    // Two different items cannot share one supplier code: an invoice with that code could not say
    // which was delivered. The row still comes in, without the code, and is listed for a person.
    const owner = existing && existing.itemId !== itemId ? existing.description : null;
    const clash = owner != null;
    if (clash) {
      notes.push(`Line ${row.line}: code ${row.code} at ${row.supplier} already belongs to "${owner}". "${description}" was imported without a code. Check which one the code is for.`);
      existing = products.find((p) => p.supplierId === supplierId && p.itemId === itemId && key(p.description) === key(description));
    }
    const id = await saveSupplierItem(q, locationId, {
      id: existing?.id ?? null,
      itemId,
      supplierId,
      code: clash ? null : row.code,
      description,
      packDescription: row.pack,
      unitsPerPack: row.unitsPerPack,
      pricedBy: row.pricedBy,
      price: row.price,
    });
    if (!id) throw new UserError("Only a buyer, manager or admin can import the catalog.");
    if (existing) summary.productsUpdated += 1;
    else {
      products.push({ id, supplierId, itemId, code: clash ? null : code, description });
      summary.productsAdded += 1;
    }
  }

  // Where things are kept, and what is on the shelf today.
  const placed = input.filter((r) => r.area && r.area.trim());
  if (placed.length) {
    const areas = new Map((await listAreas(q, locationId)).map((a) => [key(a.name), a.id]));
    // Asked up front: a refused write would undo the whole import.
    const may = (await rows<{ areas: boolean; count: boolean }>(
      q,
      `select app.has_role($1, '{manager,admin}'::public.app_role[]) as areas, app.has_role($1, '{counter,manager,admin}'::public.app_role[]) as count`,
      [locationId],
    ))[0] ?? { areas: false, count: false };
    let next = areas.size;
    const opening = new Map<string, Map<string, { unit: string; qty: number }>>();
    const done = new Set<string>();
    for (const row of placed) {
      const name = row.area!.trim().slice(0, 60);
      let areaId = areas.get(key(name));
      if (!areaId) {
        next += 1;
        const made = may.areas ? await rows<{ id: string }>(q, `insert into storage_area (location_id, name, sort_order) values ($1, $2, $3) returning id`, [locationId, name, next]) : [];
        if (!made[0]) {
          if (!notes.includes(`Storage area "${name}" is new and only a manager or admin can add it. Its items were imported without an area.`)) notes.push(`Storage area "${name}" is new and only a manager or admin can add it. Its items were imported without an area.`);
          continue;
        }
        areaId = made[0].id;
        areas.set(key(name), areaId);
        summary.areasAdded = (summary.areasAdded ?? 0) + 1;
      }
      const itemId = items.get(key(row.item))!;
      if (done.has(`${itemId}|${areaId}`)) continue;
      done.add(`${itemId}|${areaId}`);
      await q.query(`insert into item_storage (location_id, item_id, storage_area_id) values ($1, $2, $3) on conflict do nothing`, [locationId, itemId, areaId]);
      if (row.onHand != null) opening.set(areaId, (opening.get(areaId) ?? new Map()).set(itemId, { unit: row.unit.trim().toLowerCase(), qty: row.onHand }));
    }
    // An on-hand figure only ever becomes an item's first count. Anything already counted keeps its real count.
    const user = (await rows<{ id: string | null }>(q, `select auth.uid() as id`))[0]?.id;
    for (const [areaId, lines] of opening) {
      const counted = new Set(
        (await rows<{ id: string }>(q, `select distinct l.item_id as id from stock_count_line l where l.location_id = $1 and l.storage_area_id = $2`, [locationId, areaId])).map((r) => r.id),
      );
      const units = new Map(
        (await rows<{ id: string; unit: string }>(q, `select u.item_id as id, u.unit from item_unit u where u.location_id = $1 and u.position = 1 and u.item_id = any($2::uuid[])`, [locationId, [...lines.keys()]])).map((r) => [r.id, r.unit]),
      );
      const entries = [...lines].filter(([id]) => !counted.has(id) && units.has(id)).map(([itemId, l]) => ({ itemId, qty: { [units.get(itemId)!]: l.qty } }));
      if (entries.length === 0 || !user) continue;
      if (!may.count) {
        if (!notes.includes("On-hand amounts were left out: only a counter, manager or admin can record a count.")) notes.push("On-hand amounts were left out: only a counter, manager or admin can record a count.");
        continue;
      }
      const saved = await submitCount(q, locationId, { areaId, userId: user, clientId: crypto.randomUUID(), entries });
      summary.openingCounts = (summary.openingCounts ?? 0) + saved.lines;
    }
  }
  if (notes.length) summary.notes = notes;
  return summary;
}

// ---- All locations at a glance ------------------------------------------------------------

export type SiteOverview = SiteSummary & { locationId: string; name: string; brand: "bun" | "bao"; entityName: string; roles: string[]; openAlerts: number };

/** Every location the signed-in person can open, with today's key numbers. The database only returns their own. */
export async function listSiteOverview(q: Queryable, demo = false): Promise<SiteOverview[]> {
  const sites = await rows<{ locationId: string; name: string; brand: "bun" | "bao"; entityName: string; roles: string[]; openAlerts: number }>(
    q,
    `select l.id as "locationId", l.name, l.brand, e.name as "entityName", array_agg(ur.role::text order by ur.role) as roles,
            (select count(*)::int from alert a where a.location_id = l.id and a.resolved_at is null) as "openAlerts"
     from user_role ur join location l on l.id = ur.location_id and l.active join entity e on e.id = l.entity_id
     where ur.user_id = (select auth.uid()) and l.is_demo = $1
     group by l.id, l.name, l.brand, e.name order by e.name, l.name`,
    [demo],
  );
  const out: SiteOverview[] = [];
  for (const s of sites) out.push({ ...s, ...(await getSiteSummary(q, s.locationId)) });
  return out;
}
