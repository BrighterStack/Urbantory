import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveItem, saveSupplier, saveSupplierItem, submitReceipt } from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import {
  checkInvoice,
  createInvoice,
  getInvoice,
  keepPossibleDuplicate,
  listAlerts,
  listCredits,
  listInvoices,
  countInvoices,
  postInvoice,
  rejectInvoice,
  resolveAlert,
  saveInvoiceHeader,
  saveInvoiceLine,
  setCreditStatus,
} from "@/lib/invoices/data";
import type { InvoiceRead } from "@/lib/invoices/read";
import { createPgTestDb, ids } from "./helpers";

// An invoice from arrival to posting, with the security rules on. Synthetic data only.

let conn: Queryable;
let close: () => Promise<void>;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
const receiverA = "00000000-0000-0000-0000-00000000a004";

let supplierId: string;
let bunsSi: string;
let chickenSi: string;
let receiptId: string;

function read(over: Partial<InvoiceRead> = {}): InvoiceRead {
  return {
    is_invoice: true,
    supplier_name: "Northside Test Foods Inc.",
    supplier_address: null,
    supplier_phone: null,
    invoice_number: "INV-1001",
    invoice_date: "2026-12-08",
    subtotal: 204.53,
    tax: 0,
    total: 209.53,
    lines: [
      { type: "item", code: "BABUN-0048", description: "BRIOCHE BUN 4IN", pack: "48 EA", qty: 5, unit: "CS", unit_price: 24, line_total: 120 },
      { type: "item", code: null, description: "Chicken thigh boneless", pack: null, qty: 38.6, unit: "LB", unit_price: 2.19, line_total: 84.53 },
      { type: "fee", code: null, description: "Fuel surcharge", pack: null, qty: null, unit: null, unit_price: null, line_total: 5 },
    ],
    ...over,
  };
}

beforeAll(async () => {
  const pg = await createPgTestDb(async (db) => {
    await db.query(`insert into user_role (location_id, user_id, role) values ($1, $2, 'receiver')`, [ids.siteA, receiverA]);
  });
  conn = pg.conn;
  close = pg.close;

  supplierId = (await as(ids.buyerA, (q) =>
    saveSupplier(q, ids.siteA, { name: "Northside Test Foods", codePrefixes: ["BA"], orderDays: [], active: true }),
  ))!;
  const buns = (await as(ids.buyerA, (q) =>
    saveItem(q, ids.siteA, { name: "Brioche Buns", costGroup: "food", units: [{ unit: "each", factor: 1 }, { unit: "case", factor: 48 }], areaIds: [] }),
  ))!;
  const chicken = (await as(ids.buyerA, (q) =>
    saveItem(q, ids.siteA, { name: "Chicken Thigh", costGroup: "food", isCatchWeight: true, units: [{ unit: "lb", factor: 1 }], areaIds: [] }),
  ))!;
  bunsSi = (await as(ids.buyerA, (q) =>
    saveSupplierItem(q, ids.siteA, { itemId: buns, supplierId, code: "BUN-0048", description: "Brioche bun 4in", packDescription: "48 EA", unitsPerPack: 48, pricedBy: "pack", price: 24 }),
  ))!;
  chickenSi = (await as(ids.buyerA, (q) =>
    saveSupplierItem(q, ids.siteA, { itemId: chicken, supplierId, description: "Chicken thigh bnls 40lb", unitsPerPack: 40, pricedBy: "weight", price: 1.9 }),
  ))!;

  // The delivery: 4 cases of buns arrived (5 were billed), chicken weighed 38.6 lb.
  receiptId = await as(receiverA, (q) =>
    submitReceipt(q, ids.siteA, {
      supplierId,
      orderId: null,
      userId: receiverA,
      receiverName: "Sam",
      lines: [
        { supplierItemId: bunsSi, orderLineId: null, qtyReceived: 4, weightLb: null, temperatureF: null, problem: "short", note: "one case missing" },
        { supplierItemId: chickenSi, orderLineId: null, qtyReceived: 1, weightLb: 38.6, temperatureF: null, problem: null, note: "" },
      ],
    }),
  );
}, 60_000);

afterAll(async () => close?.());

describe("invoice pipeline", () => {
  let invoiceId: string;

  it("identifies the supplier, matches by code, and holds the line it cannot match", async () => {
    invoiceId = await as(ids.buyerA, (q) => createInvoice(q, ids.siteA, { read: read() }));
    const inv = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, invoiceId)))!;
    expect(inv.supplierId).toBe(supplierId);
    expect(inv.status).toBe("held");
    expect(inv.receiptId).toBe(receiptId);
    const [buns, chicken, fee] = inv.lines;
    expect(buns).toMatchObject({ supplierItemId: bunsSi, convertedQty: 240, needsReview: false, priceFlagged: false });
    expect(chicken).toMatchObject({ supplierItemId: null, needsReview: true });
    expect(fee).toMatchObject({ lineType: "fee", needsReview: false, lineTotal: 5 });
  });

  it("a person's fix is saved, checks re-run, flags show", async () => {
    const chicken = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, invoiceId)))!.lines[1];
    const status = await as(ids.buyerA, (q) =>
      saveInvoiceLine(q, ids.siteA, invoiceId, {
        id: chicken.id, lineType: "item", code: "", description: chicken.description!, qty: 38.6, unit: "LB", unitPrice: 2.19, lineTotal: 84.53, supplierItemId: chickenSi,
      }),
    );
    expect(status).toBe("ready");
    const inv = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, invoiceId)))!;
    expect(inv.lines[0]).toMatchObject({ threeWay: "billed_more_than_received", creditQty: 1 });
    expect(inv.lines[1]).toMatchObject({ supplierItemId: chickenSi, convertedQty: 38.6, threeWay: "ok", priceFlagged: true, priceChangePct: 15.26 });
    expect(inv.needsApproval).toBe(true);
    expect(inv.flagCount).toBe(2);
  });

  it("a totals mismatch holds the invoice until corrected", async () => {
    const header = { supplierId, invoiceNumber: "INV-1001", invoiceDate: "2026-12-08", receiptId };
    expect(await as(ids.buyerA, (q) => saveInvoiceHeader(q, ids.siteA, invoiceId, { ...header, total: 300 }))).toBe("held");
    const held = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, invoiceId)))!;
    expect(held.holdReason).toMatch(/add up to 209.53/);
    expect(await as(ids.buyerA, (q) => saveInvoiceHeader(q, ids.siteA, invoiceId, { ...header, total: 209.53 }))).toBe("ready");
  });

  it("the same invoice arriving again is marked a duplicate; the saved fix matched its chicken line", async () => {
    const again = await as(ids.buyerA, (q) => createInvoice(q, ids.siteA, { read: read({ invoice_number: "inv 1001" }) }));
    const inv = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, again)))!;
    expect(inv.status).toBe("duplicate");
    expect(await as(ids.buyerA, (q) => rejectInvoice(q, ids.siteA, again))).toBe(true);

    const other = await as(ids.buyerA, (q) => createInvoice(q, ids.siteA, { read: read({ invoice_number: "INV-2002" }) }));
    expect((await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, other)))!.status).toBe("duplicate"); // same date and total
    expect(await as(ids.buyerA, (q) => keepPossibleDuplicate(q, ids.siteA, other))).toBe("ready");
    const kept = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, other)))!;
    expect(kept.lines[1].supplierItemId).toBe(chickenSi);
    expect(kept.receiptId).toBeNull(); // the delivery is already claimed by the first invoice
    await as(ids.buyerA, (q) => rejectInvoice(q, ids.siteA, other));
  });

  it("a buyer cannot post an invoice that needs approval; a manager can", async () => {
    await expect(as(ids.buyerA, (q) => postInvoice(q, ids.siteA, invoiceId))).rejects.toThrow(/Only a manager or admin/);
    await as(ids.managerA, (q) => postInvoice(q, ids.siteA, invoiceId));
    const inv = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, invoiceId)))!;
    expect(inv.status).toBe("posted");
  });

  it("posting updates prices, creates the credit and raises the price alert", async () => {
    const prices = await conn.query(
      `select si.id, si.last_price::float8 as price, (select count(*)::int from price_history ph where ph.supplier_item_id = si.id) as n
       from supplier_item si where si.id = any($1::uuid[])`,
      [[bunsSi, chickenSi]],
    );
    const byId = new Map((prices.rows as { id: string; price: number; n: number }[]).map((r) => [r.id, r]));
    expect(byId.get(bunsSi)).toMatchObject({ price: 24, n: 1 }); // unchanged: no new history row
    expect(byId.get(chickenSi)).toMatchObject({ price: 2.19, n: 2 });

    const credits = await as(ids.buyerA, (q) => listCredits(q, ids.siteA));
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({ reason: "billed_not_received", qty: 1, amount: 24, status: "open" });
    expect(await as(ids.buyerA, (q) => setCreditStatus(q, ids.siteA, credits[0].id, "requested"))).toBe(true);

    const alerts = await as(ids.buyerA, (q) => listAlerts(q, ids.siteA));
    expect([...new Set(alerts.map((a) => a.type))].sort()).toEqual(["invoice_held", "price_jump", "shortage"]);
    expect(await as(ids.buyerA, (q) => resolveAlert(q, ids.siteA, alerts[0].id))).toBe(true);
  });

  it("a posted invoice cannot be changed, by anyone", async () => {
    await expect(
      as(ids.managerA, (q) => saveInvoiceHeader(q, ids.siteA, invoiceId, { supplierId, invoiceNumber: "X", invoiceDate: null, total: 1, receiptId: null })),
    ).rejects.toThrow(/posted/);
    await expect(conn.query(`update invoice_line set line_total = 1 where invoice_id = $1`, [invoiceId])).rejects.toThrow(/posted/);
    await expect(conn.query(`update invoice set total = 1 where id = $1`, [invoiceId])).rejects.toThrow(/posted/);
    expect(await as(ids.managerA, (q) => checkInvoice(q, ids.siteA, invoiceId))).toBe("posted");
  });

  it("with auto-post on, a clean invoice posts by itself", async () => {
    await conn.query(`update location set invoice_posting = 'auto_post_clean' where id = $1`, [ids.siteA]);
    const r2 = await as(receiverA, (q) =>
      submitReceipt(q, ids.siteA, {
        supplierId, orderId: null, userId: receiverA, receiverName: "Sam",
        lines: [{ supplierItemId: bunsSi, orderLineId: null, qtyReceived: 2, weightLb: null, temperatureF: null, problem: null, note: "" }],
      }),
    );
    expect(r2).toBeTruthy();
    const clean = await as(ids.buyerA, (q) =>
      createInvoice(q, ids.siteA, {
        read: read({
          invoice_number: "INV-3003", invoice_date: "2026-12-09", total: 48,
          lines: [{ type: "item", code: "BUN0048", description: "Brioche bun", pack: null, qty: 8, unit: "DZ", unit_price: 6, line_total: 48 }],
        }),
      }),
    );
    const inv = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, clean)))!;
    expect(inv.status).toBe("posted");
    expect(inv.lines[0]).toMatchObject({ convertedQty: 96, threeWay: "ok", priceFlagged: false });
  });

  it("a product listed twice in the catalog is not credited as never received", async () => {
    // Old catalogs hold the same product twice. The door received one copy; the invoice's code matches the other.
    const sauce = (await as(ids.buyerA, (q) => saveItem(q, ids.siteA, { name: "Test Sauce", costGroup: "food", units: [{ unit: "each", factor: 1 }], areaIds: [] })))!;
    const sauceAgain = (await as(ids.buyerA, (q) => saveItem(q, ids.siteA, { name: "Test Sauce (old)", costGroup: "food", units: [{ unit: "each", factor: 1 }], areaIds: [] })))!;
    const withCode = (await as(ids.buyerA, (q) => saveSupplierItem(q, ids.siteA, { itemId: sauce, supplierId, code: "SAU-12", description: "Test sauce 12 ct", unitsPerPack: 12, pricedBy: "pack", price: 30 })))!;
    const noCode = (await as(ids.buyerA, (q) => saveSupplierItem(q, ids.siteA, { itemId: sauceAgain, supplierId, description: "TEST SAUCE 12 CT", unitsPerPack: 12, pricedBy: "pack", price: 30 })))!;
    await as(receiverA, (q) =>
      submitReceipt(q, ids.siteA, {
        supplierId, orderId: null, userId: receiverA, receiverName: "Sam",
        lines: [{ supplierItemId: noCode, orderLineId: null, qtyReceived: 3, weightLb: null, temperatureF: null, problem: null, note: "" }],
      }),
    );
    const id = await as(ids.buyerA, (q) =>
      createInvoice(q, ids.siteA, {
        read: read({ invoice_number: "INV-4004", invoice_date: "2026-12-09", total: 120, lines: [{ type: "item", code: "SAU12", description: "Test sauce", pack: null, qty: 4, unit: "CS", unit_price: 30, line_total: 120 }] }),
      }),
    );
    const inv = (await as(ids.buyerA, (q) => getInvoice(q, ids.siteA, id)))!;
    // Matched to the coded copy, compared against the 3 cases received as its twin: one case to credit, not four.
    expect(inv.lines[0]).toMatchObject({ supplierItemId: withCode, threeWay: "billed_more_than_received", creditQty: 1 });
  });

  it("other sites and counters see nothing", async () => {
    expect(await as(ids.buyerB, (q) => listInvoices(q, ids.siteA))).toEqual([]);
    expect(await as(ids.buyerB, (q) => getInvoice(q, ids.siteA, invoiceId))).toBeNull();
    await expect(as(ids.counterA, (q) => createInvoice(q, ids.siteA, { read: read({ invoice_number: "Z1" }) }))).rejects.toThrow(/row-level security/);
    expect((await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, "northside"))).length).toBeGreaterThan(0);
    // The archive: filter by view, supplier and date; search reaches into the lines and amounts.
    const all = await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { view: "all" }));
    const counts = await as(ids.buyerA, (q) => countInvoices(q, ids.siteA, { view: "all" }));
    expect(counts.matching).toBe(all.length);
    expect(counts.todo + counts.posted + counts.setAside).toBe(all.length);
    const posted = await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { view: "posted" }));
    expect(posted.every((i) => i.status === "posted")).toBe(true);
    expect(posted.length).toBe(counts.posted);
    const line = (await conn.query(`select il.raw_description as d, il.line_total::float8 as t from invoice_line il where il.location_id = $1 and il.raw_description is not null limit 1`, [ids.siteA])).rows[0] as { d: string; t: number };
    expect((await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { search: String(line.d).slice(0, 6) }))).length).toBeGreaterThan(0);
    expect((await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { search: Number(line.t).toFixed(2) }))).length).toBeGreaterThan(0);
    expect(await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { search: "zzz-no-such-thing" }))).toEqual([]);
    expect(await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { from: "2099-01-01" }))).toEqual([]);
    expect((await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { to: "2099-01-01", supplierId: "not-an-id" }))).length).toBe(all.length);
    expect(await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { supplierId: "00000000-0000-0000-0000-00000000dead" }))).toEqual([]);
    expect(await as(ids.buyerA, (q) => listInvoices(q, ids.siteA, { view: "all", page: 99 }))).toEqual([]);
  });
});
