import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeMonth,
  createOrder,
  getOrder,
  markOrderSent,
  openSupplierOrder,
  saveItem,
  saveSupplierItem,
  submitCount,
} from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import { createPgTestDb, ids } from "./helpers";

// Count check, month-end lock, the supplier's order link, and alert tidy-up. Synthetic data only.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
let conn: { query(text: string, params?: unknown[]): Promise<{ rows: Row[] }> } & Queryable;
let close: () => Promise<void>;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let item: string;
let supplierItem: string;

const count = (n: number, each: number) =>
  as(ids.counterA, (q) =>
    submitCount(q, ids.siteA, { areaId: ids.areaA, userId: ids.counterA, clientId: uuid(n), entries: [{ itemId: item, qty: { each } }] }),
  );
const openAlerts = async (type: string) =>
  (await conn.query(`select payload from alert where type = $1::public.alert_type and resolved_at is null order by created_at`, [type])).rows;

beforeAll(async () => {
  const pg = await createPgTestDb();
  conn = pg.conn as unknown as typeof conn;
  close = pg.close;
  item = (await as(ids.buyerA, (q) =>
    saveItem(q, ids.siteA, { name: "Gap Test Rolls", costGroup: "food", reviewed: true, units: [{ unit: "each", factor: 1 }], areaIds: [ids.areaA] }),
  ))!;
  supplierItem = (await as(ids.buyerA, (q) =>
    saveSupplierItem(q, ids.siteA, { itemId: item, supplierId: ids.supplierA, code: "GR12", description: "Rolls 12ct", unitsPerPack: 12, pricedBy: "pack", price: 6 }),
  ))!;
}, 60_000);

afterAll(async () => close?.());

describe("count check", () => {
  it("a count that fits last count + deliveries raises nothing", async () => {
    await count(1, 10);
    await conn.query(
      `with r as (insert into receipt (location_id, supplier_id, status, receiver_name)
                  values ($1, $2, 'draft', 'T') returning id, location_id)
       insert into receipt_line (location_id, receipt_id, supplier_item_id, qty_received) select location_id, id, $3, 1 from r`,
      [ids.siteA, ids.supplierA, supplierItem],
    );
    await conn.query(`update receipt set status = 'submitted', received_at = now() where receiver_name = 'T'`);
    await count(2, 20); // 10 + one pack of 12 = 22 expected
    const line = (await conn.query(`select expected_qty_base::float8 as e from stock_count_line l join stock_count c on c.id = l.stock_count_id where c.client_id = $1`, [uuid(2)])).rows[0];
    expect(line.e).toBe(22);
    expect(await openAlerts("count_gap")).toHaveLength(0);
  });

  it("a count higher than possible raises a count alert", async () => {
    await count(3, 40); // nothing delivered since the count of 20
    const alerts = await openAlerts("count_gap");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].payload).toMatchObject({ item_name: "Gap Test Rolls", counted: 40, expected: 20 });
  });
});

describe("month-end sign-off", () => {
  it("only a manager can lock, and a locked count cannot be changed", async () => {
    await expect(as(ids.counterA, (q) => closeMonth(q, ids.siteA))).rejects.toThrow(/Only a manager|Already|already/);
    expect(await as(ids.managerA, (q) => closeMonth(q, ids.siteA))).toBe(3);
    const rows = (await conn.query(`select count_type::text as t, status::text as s, locked_by from stock_count where location_id = $1`, [ids.siteA])).rows;
    expect(rows.every((r) => r.t === "month_end" && r.s === "locked" && r.locked_by === ids.managerA)).toBe(true);
    await expect(conn.query(`update stock_count_line set qty_base = 1 where location_id = $1`, [ids.siteA])).rejects.toThrow(/locked/);
    await expect(as(ids.managerA, (q) => closeMonth(q, ids.siteA))).rejects.toThrow(/already locked/);
  });
});

describe("supplier order link", () => {
  it("shows the order without prices and records the first open after it is sent", async () => {
    await conn.query(`update location set order_approval = 'none' where id = $1`, [ids.siteA]);
    const order = await as(ids.buyerA, (q) => createOrder(q, ids.siteA, { supplierId: ids.supplierA, lines: [{ supplierItemId: supplierItem, qty: 3 }] }));
    const detail = (await as(ids.buyerA, (q) => getOrder(q, ids.siteA, order.id)))!;
    expect(await openSupplierOrder(conn, uuid(999))).toBeNull();
    expect(await openSupplierOrder(conn, "not-a-token")).toBeNull();

    // Opening before it is sent (the buyer checking the link) is not counted.
    await openSupplierOrder(conn, detail.trackingToken);
    expect((await as(ids.buyerA, (q) => getOrder(q, ids.siteA, order.id)))!.openedAt).toBeNull();

    await as(ids.buyerA, (q) => markOrderSent(q, ids.siteA, order.id, "email"));
    const view = (await openSupplierOrder(conn, detail.trackingToken))!;
    expect(view.lines).toEqual([{ description: "Rolls 12ct", code: "GR12", packDescription: null, qty: 3 }]);
    expect(JSON.stringify(view)).not.toMatch(/price|total|"id"/i);
    const first = (await conn.query(`select opened_at from purchase_order where id = $1`, [order.id])).rows[0].opened_at;
    expect(first).not.toBeNull();
    await openSupplierOrder(conn, detail.trackingToken);
    expect((await conn.query(`select opened_at from purchase_order where id = $1`, [order.id])).rows[0].opened_at).toEqual(first);
  });
});

describe("invoice alerts tidy themselves", () => {
  it("one open alert per held invoice, closed when it is no longer held", async () => {
    const id = (await conn.query(`insert into invoice (location_id, source, status, hold_reason) values ($1, 'upload', 'held', 'Choose the supplier.') returning id`, [ids.siteA])).rows[0].id;
    const mine = async () => (await openAlerts("invoice_held")).filter((a) => a.payload.invoice_id === id);
    expect(await mine()).toHaveLength(1);
    await conn.query(`update invoice set hold_reason = 'Add the invoice lines.' where id = $1`, [id]);
    expect((await mine()).map((a) => a.payload.reason)).toEqual(["Add the invoice lines."]);
    await conn.query(`update invoice set status = 'rejected' where id = $1`, [id]);
    expect(await mine()).toHaveLength(0);
  });
});
