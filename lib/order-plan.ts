import { UserError, createOrder, getOrderSheet, getSupplier, isUuid, listSuppliers, type OrderSheetLine, type Supplier } from "./data";
import type { Queryable } from "./db";
import { deliverySchedule, orderNeed, priceChangePct, type Need, type Schedule } from "./ordering";

// The order screen's plan for one supplier: when the next deliveries land, and for each product
// how fast it is used, how long stock will last, how much to order, and how the price compares
// with last time and with other suppliers.

/** Daily use is only trusted once there are this many days of posted invoices behind it. */
export const USAGE_MIN_DAYS = 14;
const USAGE_WINDOW_DAYS = 28;
/** Daily use from counts needs the first and last count in the window to be at least this far apart. */
export const COUNT_USAGE_MIN_DAYS = 7;

export type PlanLine = OrderSheetLine &
  Omit<Need, "packs"> & {
    min: number | null;
    /**
     * What goes out per day, in the item's count unit. From counts where there are enough of them:
     * (first count in the last four weeks + deliveries since - latest count) / days between. Otherwise
     * the average bought per day from posted invoices. Null when there is not enough history for either.
     */
    usagePerDay: number | null;
    usageFrom: "counts" | "purchases" | null;
    /** The price before the current one, and the % move since. */
    prevPrice: number | null;
    priceChangePct: number | null;
    lastOrder: { qty: number; date: string } | null;
    /** Another supplier selling the same item for less per count unit. */
    cheaper: { supplierName: string; perUnit: number; ownPerUnit: number } | null;
    /**
     * Set when this item is usually bought from a different supplier (the one it was last ordered
     * or invoiced from; never bought anywhere: the cheapest). Nothing is suggested here then, so the
     * same shortfall is not ordered from every supplier that sells it.
     */
    usualSupplier: string | null;
    /** Packs needed if the item were ordered from this supplier, whether or not it is the usual one. */
    packsHere: number;
  };

export type OrderPlan = { supplier: Supplier; schedule: Schedule; lines: PlanLine[] };

type Extra = {
  supplierItemId: string;
  min: number | null;
  usagePerDay: number | null;
  countUsagePerDay: number | null;
  prevPrice: number | null;
  lastOrder: { qty: number; date: string } | null;
  other: { supplierName: string; perUnit: number } | null;
  usual: { id: string; supplierName: string } | null;
};

export async function getOrderPlan(q: Queryable, locationId: string, supplierId: string): Promise<OrderPlan | null> {
  const supplier = await getSupplier(q, locationId, supplierId);
  if (!supplier) return null;
  return (await buildPlans(q, locationId, [supplier], supplierId))[0] ?? null;
}

/**
 * The plan for one supplier, or for all the given suppliers at once (supplierId null). Stock,
 * usage and prices are read in two queries however many suppliers there are.
 */
async function buildPlans(q: Queryable, locationId: string, suppliers: Supplier[], supplierId: string | null): Promise<OrderPlan[]> {

  const clock = (
    await q.query(
      `select extract(dow from x.n)::int as dow, to_char(x.n, 'HH24:MI') as time, to_char(x.n, 'YYYY-MM-DD') as date
       from (select now() at time zone l.timezone as n from location l where l.id = $1) x`,
      [locationId],
    )
  ).rows[0] as { dow: number; time: string; date: string };
  const sheet = await getOrderSheet(q, locationId, supplierId);
  const extras = (
    await q.query(
      `with posted as (
         select i.id, coalesce(i.invoice_date, i.posted_at::date) as day
         from invoice i where i.location_id = $1 and i.status = 'posted'
       ),
       span as (
         select least($4::int, ($3::date - min(day)) + 1)::int as days from posted where day <= $3::date
       ),
       pair_first as (
         select distinct on (l.item_id, l.storage_area_id) l.item_id, l.qty_base, c.submitted_at
         from stock_count_line l
         join stock_count c on c.id = l.stock_count_id and c.status in ('submitted', 'locked')
         join item_storage s on s.item_id = l.item_id and s.storage_area_id = l.storage_area_id
         where c.location_id = $1 and c.submitted_at > now() - make_interval(days => $4::int)
         order by l.item_id, l.storage_area_id, c.submitted_at asc
       ),
       pair_last as (
         select distinct on (l.item_id, l.storage_area_id) l.item_id, l.qty_base, c.submitted_at
         from stock_count_line l
         join stock_count c on c.id = l.stock_count_id and c.status in ('submitted', 'locked')
         join item_storage s on s.item_id = l.item_id and s.storage_area_id = l.storage_area_id
         where c.location_id = $1 and c.submitted_at > now() - make_interval(days => $4::int)
         order by l.item_id, l.storage_area_id, c.submitted_at desc
       ),
       opened as (select item_id, sum(qty_base) as qty, max(submitted_at) as at from pair_first group by item_id),
       closed as (select item_id, sum(qty_base) as qty, max(submitted_at) as at from pair_last group by item_id),
       -- Used between the opening and the latest count = opening + delivered in between - latest.
       count_use as (
         select o.item_id,
                (o.qty + coalesce((
                   select sum(case when rsi.priced_by = 'weight' and rl.actual_weight_lb is not null then rl.actual_weight_lb
                                   else rl.qty_received * rsi.units_per_pack end)
                   from receipt_line rl
                   join receipt r on r.id = rl.receipt_id and r.status = 'submitted'
                   join supplier_item rsi on rsi.id = rl.supplier_item_id
                   where rsi.item_id = o.item_id and rl.problem is distinct from 'refused'
                     and r.received_at > o.at and r.received_at <= c.at), 0) - c.qty)::float8 as used,
                (extract(epoch from c.at - o.at) / 86400)::float8 as days
         from opened o join closed c on c.item_id = o.item_id
       ),
       used as (
         select si.item_id, sum(il.converted_qty)::float8 as qty
         from posted p
         join invoice_line il on il.invoice_id = p.id and il.line_type = 'item' and il.converted_qty is not null
         join supplier_item si on si.id = il.supplier_item_id
         where p.day <= $3::date and p.day > $3::date - $4::int
         group by si.item_id
       )
       select si.id as "supplierItemId", it.min::float8 as min,
              case when sp.days >= $5::int then u.qty / sp.days end as "usagePerDay",
              case when cu.days >= $6::int and cu.used >= 0 then cu.used / cu.days end as "countUsagePerDay",
              (select ph.price::float8 from price_history ph
                where ph.supplier_item_id = si.id and ph.price <> si.last_price
                order by ph.effective_date desc, ph.created_at desc limit 1) as "prevPrice",
              (select json_build_object('qty', pl.qty_ordered::float8, 'date', to_char(po.created_at at time zone l.timezone, 'Mon FMDD'))
                 from purchase_order_line pl
                 join purchase_order po on po.id = pl.purchase_order_id and po.status <> 'cancelled'
                where pl.supplier_item_id = si.id order by po.created_at desc limit 1) as "lastOrder",
              (select json_build_object('supplierName', s2.name,
                        'perUnit', (case when o.priced_by = 'weight' then o.last_price else o.last_price / o.units_per_pack end)::float8)
                 from supplier_item o join supplier s2 on s2.id = o.supplier_id and s2.active
                where o.item_id = si.item_id and o.id <> si.id and o.active and o.last_price is not null and o.units_per_pack > 0
                order by (case when o.priced_by = 'weight' then o.last_price else o.last_price / o.units_per_pack end) limit 1) as other,
              (select json_build_object('id', o.id, 'supplierName', s2.name)
                 from supplier_item o join supplier s2 on s2.id = o.supplier_id and s2.active
                 left join lateral (select max(po.created_at) as at from purchase_order_line pl
                                      join purchase_order po on po.id = pl.purchase_order_id and po.status <> 'cancelled'
                                     where pl.supplier_item_id = o.id) lo on true
                 left join lateral (select max(ph.effective_date)::timestamptz as at from price_history ph
                                     where ph.supplier_item_id = o.id and ph.source = 'invoice') li on true
                where o.item_id = si.item_id and o.active
                order by greatest(lo.at, li.at) desc nulls last,
                         (case when o.units_per_pack > 0 then case when o.priced_by = 'weight' then o.last_price else o.last_price / o.units_per_pack end end) asc nulls last,
                         o.id
                limit 1) as usual
       from supplier_item si
       join item it on it.id = si.item_id
       join location l on l.id = si.location_id
       cross join span sp
       left join used u on u.item_id = si.item_id
       left join count_use cu on cu.item_id = si.item_id
       where si.location_id = $1 and ($2::uuid is null or si.supplier_id = $2)`,
      [locationId, supplierId, clock.date, USAGE_WINDOW_DAYS, USAGE_MIN_DAYS, COUNT_USAGE_MIN_DAYS],
    )
  ).rows as Extra[];
  const extra = new Map(extras.map((e) => [e.supplierItemId, e]));

  return suppliers.map((supplier) => {
  const schedule = deliverySchedule(supplier, clock);
  const lines: PlanLine[] = sheet.filter((l) => l.supplierId === supplier.id).map((l) => {
    const e = extra.get(l.supplierItemId);
    // Counts say what actually went out (sold, wasted or given away); purchases are the fallback.
    const fromCounts = e?.countUsagePerDay != null && e.countUsagePerDay > 0 ? e.countUsagePerDay : null;
    const fromPurchases = e?.usagePerDay != null && e.usagePerDay > 0 ? e.usagePerDay : null;
    const usagePerDay = fromCounts ?? fromPurchases;
    const usageFrom = fromCounts != null ? ("counts" as const) : fromPurchases != null ? ("purchases" as const) : null;
    const usualSupplier = e?.usual && e.usual.id !== l.supplierItemId ? e.usual.supplierName : null;
    const { packs: needPacks, ...need } = orderNeed({
      counted: l.counted,
      onHand: l.onHand,
      onOrder: l.onOrder,
      par: l.par,
      min: e?.min ?? null,
      usagePerDay,
      unitsPerPack: l.unitsPerPack,
      coverDays: schedule.coverDays,
      deliveryInDays: schedule.deliveryInDays,
    });
    const ownPerUnit = l.lastPrice == null ? null : l.pricedBy === "weight" ? l.lastPrice : l.lastPrice / l.unitsPerPack;
    // Only worth mentioning when the other supplier is at least 1% cheaper.
    const cheaper = e?.other && ownPerUnit != null && e.other.perUnit < ownPerUnit * 0.99 ? { ...e.other, ownPerUnit } : null;
    return {
      ...l,
      ...need,
      suggested: usualSupplier ? 0 : needPacks,
      packsHere: needPacks,
      usualSupplier,
      min: e?.min ?? null,
      usagePerDay,
      usageFrom,
      prevPrice: e?.prevPrice ?? null,
      priceChangePct: priceChangePct(l.lastPrice, e?.prevPrice ?? null),
      lastOrder: e?.lastOrder ?? null,
      cheaper,
    };
  });
  return { supplier, schedule, lines };
  });
}

// ---- One order sheet across every supplier -----------------------------------

export type ItemOption = {
  supplierItemId: string;
  supplierId: string;
  supplierName: string;
  description: string;
  packDescription: string | null;
  unitsPerPack: number;
  packCost: number | null;
  /** Price per count unit, so suppliers with different pack sizes compare fairly. */
  perUnit: number | null;
  orderDate: string;
  deliveryDate: string;
  /** Packs needed if ordered from this supplier (pack sizes and delivery days differ). */
  packs: number;
  usual: boolean;
  cheapest: boolean;
};
export type ItemNeed = {
  itemId: string;
  itemName: string;
  baseUnit: string | null;
  onHand: number;
  onOrder: number;
  par: number | null;
  counted: boolean;
  usagePerDay: number | null;
  daysLeft: number | null;
  /** Roughly how much is needed, in the item's count unit. 0 when nothing is needed. */
  needQty: number;
  /** Runs out before the usual supplier's order would arrive. */
  runsShort: boolean;
  options: ItemOption[];
};
export type OrderSheet = {
  items: ItemNeed[];
  /** Each supplier's name and minimum order, by supplier id, for the running totals. */
  suppliers: Record<string, { name: string; minimum: number | null }>;
};

/**
 * The order sheet starts from items, not suppliers. For each item: what is on hand, how fast it
 * goes, and how much is needed. Only then, where to buy it: every supplier that sells it, with
 * the price per count unit and the delivery day, the usual one chosen to begin with.
 */
export async function getOrderSheetAll(q: Queryable, locationId: string): Promise<OrderSheet> {
  const suppliers = (await listSuppliers(q, locationId)).filter((s) => s.active);
  const byItem = new Map<string, ItemNeed>();
  for (const plan of await buildPlans(q, locationId, suppliers, null)) {
    const s = plan.supplier;
    for (const l of plan.lines) {
      const item: ItemNeed = byItem.get(l.itemId) ?? {
        itemId: l.itemId,
        itemName: l.itemName,
        baseUnit: l.baseUnit,
        onHand: l.onHand,
        onOrder: l.onOrder,
        par: l.par,
        counted: l.counted,
        usagePerDay: l.usagePerDay,
        daysLeft: l.daysLeft,
        needQty: 0,
        runsShort: false,
        options: [],
      };
      const priced = l.lastPrice != null && l.unitsPerPack > 0;
      item.options.push({
        supplierItemId: l.supplierItemId,
        supplierId: s.id,
        supplierName: s.name,
        description: l.description,
        packDescription: l.packDescription,
        unitsPerPack: l.unitsPerPack,
        packCost: l.lastPrice == null ? null : l.pricedBy === "weight" ? l.lastPrice * l.unitsPerPack : l.lastPrice,
        perUnit: priced ? (l.pricedBy === "weight" ? l.lastPrice! : l.lastPrice! / l.unitsPerPack) : null,
        orderDate: plan.schedule.orderDate,
        deliveryDate: plan.schedule.deliveryDate,
        packs: l.packsHere,
        usual: l.usualSupplier == null,
        cheapest: false,
      });
      if (l.usualSupplier == null) {
        item.runsShort = l.runsShort && l.packsHere > 0;
        item.needQty = l.packsHere * l.unitsPerPack;
      }
      byItem.set(l.itemId, item);
    }
  }
  const items = [...byItem.values()];
  for (const item of items) {
    // Exactly one usual supplier (the first, if history does not single one out), and the cheapest per count unit marked.
    const usual = item.options.find((o) => o.usual) ?? item.options[0];
    for (const o of item.options) o.usual = o === usual;
    if (item.needQty === 0) item.needQty = usual.packs * usual.unitsPerPack;
    const priced = item.options.filter((o) => o.perUnit != null);
    if (priced.length > 1) priced.reduce((best, o) => (o.perUnit! < best.perUnit! ? o : best)).cheapest = true;
    item.options.sort((a, b) => Number(b.usual) - Number(a.usual) || (a.perUnit ?? Infinity) - (b.perUnit ?? Infinity));
  }
  // What needs ordering first (most urgent on top), then everything else by name.
  const rank = (i: ItemNeed) => (i.runsShort ? 0 : i.needQty > 0 ? 1 : 2);
  items.sort((a, b) => rank(a) - rank(b) || a.itemName.localeCompare(b.itemName));
  return { items, suppliers: Object.fromEntries(suppliers.map((s) => [s.id, { name: s.name, minimum: s.minimumOrder }])) };
}

/**
 * Turn the filled-in sheet into orders: one per supplier, each with that supplier's next delivery
 * date. All of them are created, or none.
 */
export async function createOrdersFromSheet(
  q: Queryable,
  locationId: string,
  lines: { supplierItemId: string; qty: number }[],
): Promise<{ id: string; supplierName: string; status: string }[]> {
  const wanted = lines.filter((l) => isUuid(l.supplierItemId) && Number.isFinite(l.qty) && l.qty > 0);
  if (wanted.length === 0) throw new UserError("Enter an amount for at least one item.");
  const owners = (
    await q.query(
      `select si.id, si.supplier_id as "supplierId", s.name as "supplierName"
       from supplier_item si join supplier s on s.id = si.supplier_id and s.active
       where si.location_id = $1 and si.active and si.id = any($2::uuid[])`,
      [locationId, wanted.map((l) => l.supplierItemId)],
    )
  ).rows as { id: string; supplierId: string; supplierName: string }[];
  const ownerOf = new Map(owners.map((o) => [o.id, o]));
  const bySupplier = new Map<string, { name: string; lines: { supplierItemId: string; qty: number }[] }>();
  for (const l of wanted) {
    const owner = ownerOf.get(l.supplierItemId);
    if (!owner) throw new UserError("One of those products is no longer available. Reload the page and try again.");
    const group = bySupplier.get(owner.supplierId) ?? { name: owner.supplierName, lines: [] };
    group.lines.push(l);
    bySupplier.set(owner.supplierId, group);
  }
  const created: { id: string; supplierName: string; status: string }[] = [];
  for (const [supplierId, group] of [...bySupplier].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    const plan = await getOrderPlan(q, locationId, supplierId);
    const order = await createOrder(q, locationId, { supplierId, lines: group.lines, expectedDate: plan?.schedule.deliveryDate ?? null });
    created.push({ id: order.id, supplierName: group.name, status: order.status });
  }
  return created;
}
