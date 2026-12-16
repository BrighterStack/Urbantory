import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrder, getOrder, markOrderSent, submitReceipt } from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import { createInvoice, listAwaitedInvoices, rejectInvoice, saveInvoiceHeader } from "@/lib/invoices/data";
import { createPgTestDb, ids } from "./helpers";

// The "Waiting for invoice" list: every received delivery stays on it until an invoice is matched to it.

let conn: Queryable;
let close: () => Promise<void>;
const buyer = <T>(fn: (q: Queryable) => Promise<T>) => withUser(conn, ids.buyerA, fn);
const list = () => buyer((q) => listAwaitedInvoices(q, ids.siteA));
const deliver = (daysAgo: number) =>
  conn
    .query(`insert into receipt (location_id, supplier_id, status, received_at, receiver_name) values ($1, $2, 'submitted', now() - make_interval(days => $3), 'Sam') returning id`, [ids.siteA, ids.supplierA, daysAgo])
    .then((r) => (r.rows[0] as { id: string }).id);
const invoice = async (receiptId: string | null, number: string) => {
  const id = await buyer((q) => createInvoice(q, ids.siteA, { read: null }));
  await buyer((q) => saveInvoiceHeader(q, ids.siteA, id, { supplierId: ids.supplierA, invoiceNumber: number, invoiceDate: null, total: 10, receiptId }));
  return id;
};

beforeAll(async () => {
  ({ conn, close } = await createPgTestDb());
  await conn.query(`update supplier_item set last_price = 6 where id = $1`, [ids.supplierItemA]);
}, 60_000);
afterAll(() => close());

describe("waiting for invoice", () => {
  let old: string;
  let fresh: string;

  it("lists deliveries with no invoice, longest wait first, and marks the overdue ones", async () => {
    expect(await list()).toEqual([]);
    old = await deliver(5);
    const order = await buyer((q) => createOrder(q, ids.siteA, { supplierId: ids.supplierA, expectedDate: "2026-12-16", lines: [{ supplierItemId: ids.supplierItemA, qty: 4 }] }));
    await buyer((q) => markOrderSent(q, ids.siteA, order.id, "email"));
    const orderLineId = (await buyer((q) => getOrder(q, ids.siteA, order.id)))!.lines[0].id;
    await buyer((q) =>
      submitReceipt(q, ids.siteA, {
        supplierId: ids.supplierA,
        orderId: order.id,
        userId: ids.buyerA,
        receiverName: "Sam",
        lines: [{ supplierItemId: ids.supplierItemA, orderLineId, qtyReceived: 4, problem: null, note: "" }],
      }),
    );
    const rows = await list();
    expect(rows).toMatchObject([
      { receiptId: old, days: 5, overdue: true, orderId: null, orderTotal: null, maybe: null, receiverName: "Sam" },
      { days: 0, overdue: false, orderId: order.id, orderTotal: 24 },
    ]);
    fresh = rows[1].receiptId;
  });

  it("follows the location's own number of days", async () => {
    await conn.query(`update location set invoice_reminder_days = 7 where id = $1`, [ids.siteA]);
    expect((await list()).map((r) => r.overdue)).toEqual([false, false]);
    await conn.query(`update location set invoice_reminder_days = 2 where id = $1`, [ids.siteA]);
  });

  it("drops a delivery once its invoice is matched, and brings it back if that invoice is rejected", async () => {
    const id = await invoice(old, "W-1");
    expect((await list()).map((r) => r.receiptId)).toEqual([fresh]);
    await buyer((q) => rejectInvoice(q, ids.siteA, id));
    expect((await list()).map((r) => r.receiptId)).toEqual([old, fresh]);
  });

  it("points at an invoice from that supplier that is not tied to a delivery", async () => {
    // Two deliveries could both be the one, so it is not matched by itself.
    const id = await invoice(null, "W-2");
    expect((await list()).map((r) => r.maybe)).toEqual([{ id, number: "W-2" }, { id, number: "W-2" }]);
  });

  it("shows nothing to another location's people", async () => {
    expect(await withUser(conn, ids.buyerB, (q) => listAwaitedInvoices(q, ids.siteA))).toEqual([]);
  });
});
