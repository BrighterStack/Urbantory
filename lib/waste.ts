import { UserError, isUuid } from "./data";
import type { Queryable } from "./db";
import { listItemCosts } from "./recipes/data";

// The waste log: what was thrown away, how much and why. It does not change stock (the next
// count does that); it explains where stock went, so "used" can be split into sold and wasted.

export const WASTE_REASONS = ["spoiled", "expired", "dropped", "prep_mistake", "overproduction", "staff_meal", "other"] as const;
export const WASTE_REASON_LABEL: Record<string, string> = {
  spoiled: "Spoiled",
  expired: "Out of date",
  dropped: "Dropped or spilled",
  prep_mistake: "Prep mistake",
  overproduction: "Made too much",
  staff_meal: "Staff meal",
  other: "Other",
};

export type WasteRow = { id: string; itemName: string; qty: number; unit: string | null; reason: string; note: string | null; at: string; value: number | null };
export type WasteLog = { rows: WasteRow[]; days: number; totalValue: number; unpriced: number };

export async function logWaste(
  q: Queryable,
  locationId: string,
  input: { itemId: string; qty: number | null; reason: string; note?: string },
): Promise<string> {
  if (!isUuid(input.itemId)) throw new UserError("Choose the item.");
  if (input.qty == null || !(input.qty > 0) || !(input.qty < 1e6)) throw new UserError("Enter how much was wasted.");
  if (!(WASTE_REASONS as readonly string[]).includes(input.reason)) throw new UserError("Choose a reason.");
  const res = await q.query(
    `insert into waste_log (location_id, item_id, qty_base, reason, note, logged_by)
     select $1, i.id, $3, $4, $5, (select auth.uid()) from item i where i.id = $2 and i.location_id = $1 returning id`,
    [locationId, input.itemId, input.qty, input.reason, input.note?.trim().slice(0, 300) || null],
  );
  const row = res.rows[0] as { id: string } | undefined;
  if (!row) throw new UserError("Choose the item.");
  return row.id;
}

/** The last few days of waste. Money values are only filled in when showValue is true (buyers and up). */
export async function listWaste(q: Queryable, locationId: string, showValue: boolean, days = 7): Promise<WasteLog> {
  const res = await q.query(
    `select w.id, w.item_id as "itemId", i.name as "itemName", w.qty_base::float8 as qty, w.reason, w.note,
            (select u.unit from item_unit u where u.item_id = i.id and u.position = 1) as unit,
            to_char(w.created_at at time zone l.timezone, 'Dy Mon FMDD, FMHH12:MI AM') as at
     from waste_log w join item i on i.id = w.item_id join location l on l.id = w.location_id
     where w.location_id = $1 and w.created_at > now() - make_interval(days => $2::int)
     order by w.created_at desc limit 300`,
    [locationId, days],
  );
  const costs = showValue ? new Map((await listItemCosts(q, locationId)).map((c) => [c.itemId, c.costPerBase])) : new Map<string, number | null>();
  let totalValue = 0;
  let unpriced = 0;
  const rows = (res.rows as (Omit<WasteRow, "value"> & { itemId: string })[]).map(({ itemId, ...r }) => {
    const cost = costs.get(itemId);
    const value = showValue && cost != null ? Math.round(r.qty * cost * 100) / 100 : null;
    if (value != null) totalValue += value;
    else if (showValue) unpriced += 1;
    return { ...r, value };
  });
  return { rows, days, totalValue: Math.round(totalValue * 100) / 100, unpriced };
}
