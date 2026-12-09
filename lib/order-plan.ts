import { getOrderSheet, getSupplier, type OrderSheetLine, type Supplier } from "./data";
import type { Queryable } from "./db";
import { deliverySchedule, orderNeed, priceChangePct, type Need, type Schedule } from "./ordering";

// The order screen's plan for one supplier: when the next deliveries land, and for each product
// how fast it is used, how long stock will last, how much to order, and how the price compares
// with last time and with other suppliers.

/** Daily use is only trusted once there are this many days of posted invoices behind it. */
export const USAGE_MIN_DAYS = 14;
const USAGE_WINDOW_DAYS = 28;

export type PlanLine = OrderSheetLine &
  Omit<Need, "packs"> & {
    min: number | null;
    /** Average bought per day over the last four weeks, in the item's count unit. Null when there is not enough history. */
    usagePerDay: number | null;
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
  };

export type OrderPlan = { supplier: Supplier; schedule: Schedule; lines: PlanLine[] };

type Extra = {
  supplierItemId: string;
  min: number | null;
  usagePerDay: number | null;
  prevPrice: number | null;
  lastOrder: { qty: number; date: string } | null;
  other: { supplierName: string; perUnit: number } | null;
  usual: { id: string; supplierName: string } | null;
};

export async function getOrderPlan(q: Queryable, locationId: string, supplierId: string): Promise<OrderPlan | null> {
  const supplier = await getSupplier(q, locationId, supplierId);
  if (!supplier) return null;

  const clock = (
    await q.query(
      `select extract(dow from x.n)::int as dow, to_char(x.n, 'HH24:MI') as time, to_char(x.n, 'YYYY-MM-DD') as date
       from (select now() at time zone l.timezone as n from location l where l.id = $1) x`,
      [locationId],
    )
  ).rows[0] as { dow: number; time: string; date: string };
  const schedule = deliverySchedule(supplier, clock);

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
       where si.location_id = $1 and si.supplier_id = $2`,
      [locationId, supplierId, clock.date, USAGE_WINDOW_DAYS, USAGE_MIN_DAYS],
    )
  ).rows as Extra[];
  const extra = new Map(extras.map((e) => [e.supplierItemId, e]));

  const lines: PlanLine[] = sheet.map((l) => {
    const e = extra.get(l.supplierItemId);
    const usagePerDay = e?.usagePerDay != null && e.usagePerDay > 0 ? e.usagePerDay : null;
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
      usualSupplier,
      min: e?.min ?? null,
      usagePerDay,
      prevPrice: e?.prevPrice ?? null,
      priceChangePct: priceChangePct(l.lastPrice, e?.prevPrice ?? null),
      lastOrder: e?.lastOrder ?? null,
      cheaper,
    };
  });
  return { supplier, schedule, lines };
}
