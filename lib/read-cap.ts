import type { Queryable } from "./db";

/** Photos and PDFs a location may send to the paid reader in any 24 hours. Set AI_READS_PER_DAY to change it. */
export function readsPerDay(): number {
  const n = Number(process.env.AI_READS_PER_DAY);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 150;
}

/**
 * Record one read for the location, unless it has used up today's allowance. Returns false when
 * the cap is reached (the caller then keeps the file and asks the person to type it in).
 */
export async function claimRead(q: Queryable, locationId: string, kind: "invoice" | "catalog", limit = readsPerDay()): Promise<boolean> {
  const used = await q.query(`select count(*)::int as n from ai_read where location_id = $1 and created_at > now() - interval '24 hours'`, [locationId]);
  if ((used.rows[0] as { n: number }).n >= limit) return false;
  await q.query(`insert into ai_read (location_id, user_id, kind) values ($1, (select auth.uid()), $2)`, [locationId, kind]);
  return true;
}
