import { listSiteOverview, type SiteOverview } from "./data";
import type { Queryable } from "./db";
import { getFoodCost, getMargins } from "./recipes/data";

// The corp view: every location the signed-in person can open, side by side, plus what needs
// attention anywhere. Everything is read as that person, so the database only returns the
// locations (and the kinds of record) their roles allow. Nothing here widens access.

export type CorpSite = SiteOverview & {
  invoicesWaiting: number;
  /** Margin and spend are only loaded where the person buys or manages. */
  money: { marginPct: number | null; dishes: number; foodCost: number } | null;
};
export type CorpAlert = { id: string; type: string; payload: Record<string, unknown>; locationId: string; locationName: string; brand: "bun" | "bao"; createdAt: string };
export type CorpInvoice = { id: string; status: string; supplierName: string | null; invoiceNumber: string | null; total: number | null; locationId: string; locationName: string; brand: "bun" | "bao" };
export type CorpOrder = { id: string; supplierName: string; locationId: string; locationName: string; brand: "bun" | "bao"; createdAt: string };
export type CorpView = {
  sites: CorpSite[];
  alerts: CorpAlert[];
  invoices: CorpInvoice[];
  orders: CorpOrder[];
  totals: { openAlerts: number; invoicesWaiting: number; belowPar: number; deliveriesLate: number; ordersWaitingApproval: number; marginPct: number | null };
  days: number;
  demo: boolean;
};

const DAYS = 14;
const WAITING = "('received', 'in_review', 'held', 'ready')";

/** demo = true shows only the demo locations; otherwise they are left out. */
export async function getCorpView(q: Queryable, demo = false): Promise<CorpView> {
  const overview = await listSiteOverview(q, demo);
  const waiting = new Map(
    (
      (await q.query(`select location_id as id, count(*)::int as n from invoice where status in ${WAITING} and location_id in (select id from location where is_demo = $1) group by location_id`, [demo])).rows as { id: string; n: number }[]
    ).map((r) => [r.id, r.n]),
  );
  const sites: CorpSite[] = [];
  for (const s of overview) {
    const seesMoney = s.roles.some((r) => r === "buyer" || r === "manager" || r === "admin");
    const fc = seesMoney ? await getFoodCost(q, s.locationId, DAYS) : null;
    const m = seesMoney ? await getMargins(q, s.locationId) : null;
    sites.push({
      ...s,
      invoicesWaiting: waiting.get(s.locationId) ?? 0,
      money: fc && m ? { marginPct: m.averagePct, dishes: m.dishes.filter((d) => d.complete).length, foodCost: fc.foodCost } : null,
    });
  }

  const alerts = (
    await q.query(
      `select a.id, a.type::text as type, a.payload, l.id as "locationId", l.name as "locationName", l.brand,
              to_char(a.created_at at time zone l.timezone, 'Mon FMDD') as "createdAt"
       from alert a join location l on l.id = a.location_id and l.active and l.is_demo = $1
       where a.resolved_at is null order by a.created_at desc limit 30`,
      [demo],
    )
  ).rows as CorpAlert[];
  const invoices = (
    await q.query(
      `select i.id, i.status::text as status, coalesce(s.name, i.supplier_name_read) as "supplierName", i.invoice_number as "invoiceNumber",
              i.total::float8 as total, l.id as "locationId", l.name as "locationName", l.brand
       from invoice i join location l on l.id = i.location_id and l.active and l.is_demo = $1 left join supplier s on s.id = i.supplier_id
       where i.status in ${WAITING} order by i.created_at desc limit 30`,
      [demo],
    )
  ).rows as CorpInvoice[];
  const orders = (
    await q.query(
      `select po.id, s.name as "supplierName", l.id as "locationId", l.name as "locationName", l.brand,
              to_char(po.created_at at time zone l.timezone, 'Mon FMDD') as "createdAt"
       from purchase_order po join location l on l.id = po.location_id and l.active and l.is_demo = $1 join supplier s on s.id = po.supplier_id
       where po.status = 'pending_approval' order by po.created_at desc limit 30`,
      [demo],
    )
  ).rows as CorpOrder[];

  const sum = (f: (s: CorpSite) => number) => sites.reduce((n, s) => n + f(s), 0);
  // Group margin: the average across every costed dish at every location.
  const dishes = sum((s) => s.money?.dishes ?? 0);
  const marginSum = sum((s) => (s.money?.marginPct ?? 0) * (s.money?.dishes ?? 0));
  return {
    sites,
    alerts,
    invoices,
    orders,
    days: DAYS,
    demo,
    totals: {
      openAlerts: sum((s) => s.openAlerts),
      invoicesWaiting: sum((s) => s.invoicesWaiting),
      belowPar: sum((s) => s.belowPar),
      deliveriesLate: sum((s) => s.deliveriesLate),
      ordersWaitingApproval: sum((s) => s.ordersWaitingApproval),
      marginPct: dishes > 0 ? Math.round((marginSum / dishes) * 10) / 10 : null,
    },
  };
}
