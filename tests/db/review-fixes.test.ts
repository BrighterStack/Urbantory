import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getCountSheet, listWalkOrder, saveWalkOrder, updateOrderLines, editOrder, createOrder, getOrder, listAreas, listItems, markOrderSent, saveArea, saveItem, saveSupplier, saveSupplierItem, submitCount, submitReceipt } from "@/lib/data";
import { getSite, grantRole, listSiteRoles, withUser, type Queryable } from "@/lib/db";
import { openDemo } from "@/lib/demo";
import { claimRead } from "@/lib/read-cap";
import { listAlerts } from "@/lib/invoices/data";
import { createOrdersFromSheet, getOrderPlan, getOrderSheetAll } from "@/lib/order-plan";
import { getWeeklyFoodCost, saveSalesDay } from "@/lib/recipes/data";
import { addCredit, addProductFromLine, createInvoice, getInvoice, listCredits, postInvoice } from "@/lib/invoices/data";
import { createPgTestDb, ids } from "./helpers";

// The stock, receiving and credit bugs found in the December review. Each test is the scenario
// that used to go wrong. Synthetic data only.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
let conn: { query(text: string, params?: unknown[]): Promise<{ rows: Row[] }> } & Queryable;
let close: () => Promise<void>;
// The manager is also made admin, receiver and buyer here so one person can walk each scenario.
const me = ids.managerA;
const run = <T>(fn: (q: Queryable) => Promise<T>) => withUser(conn, me, fn);
const site = ids.siteA;

let supplierId: string;
let area1: string;
let area2: string;
const onHand = async (itemId: string) => (await run((q) => listItems(q, site))).find((i) => i.id === itemId)!;
const count = (areaId: string, entries: { itemId: string; qty: Record<string, number> }[], countedAt?: string) =>
  run((q) => submitCount(q, site, { areaId, userId: me, clientId: crypto.randomUUID(), entries, countedAt }));
const item = (name: string, areaIds: string[], extra: object = {}) =>
  run((q) => saveItem(q, site, { name, costGroup: "food", units: [{ unit: "each", factor: 1 }], areaIds, reviewed: true, ...extra })) as Promise<string>;
const product = (itemId: string, code: string, extra: object = {}) =>
  run((q) => saveSupplierItem(q, site, { itemId, supplierId, code, description: `${code} product`, unitsPerPack: 10, pricedBy: "pack", price: 10, ...extra })) as Promise<string>;
const deliver = (lines: { supplierItemId: string; qtyReceived: number | null; problem?: "refused" | "short" | null; weightLb?: number }[], clientId?: string) =>
  run((q) => submitReceipt(q, site, { supplierId, orderId: null, userId: me, receiverName: "Pat", lines, clientId }));
const order = async (lines: { supplierItemId: string; qty: number }[]) => {
  const o = await run((q) => createOrder(q, site, { supplierId, lines }));
  await run((q) => markOrderSent(q, site, o.id, "email"));
  return (await run((q) => getOrder(q, site, o.id)))!;
};

beforeAll(async () => {
  const db = await createPgTestDb();
  conn = db.conn as unknown as typeof conn;
  close = db.close;
  await conn.query(
    `insert into user_role (location_id, user_id, role) select $1, $2, r::public.app_role from unnest(array['admin','buyer','receiver','counter']) r`,
    [site, me],
  );
  supplierId = (await run((q) => saveSupplier(q, site, { name: "Review Test Foods", orderDays: [], active: true })))!;
  await run((q) => saveArea(q, site, { name: "Review Shelf One", sortOrder: 50, active: true }));
  await run((q) => saveArea(q, site, { name: "Review Shelf Two", sortOrder: 51, active: true }));
  const areas = await run((q) => listAreas(q, site));
  area1 = areas.find((a) => a.name === "Review Shelf One")!.id;
  area2 = areas.find((a) => a.name === "Review Shelf Two")!.id;
}, 60_000);

afterAll(async () => close?.());

describe("stock on hand", () => {
  it("an item skipped on a later count sheet keeps its last counted amount", async () => {
    const kept = await item("Skipped Sauce", [area1]);
    const other = await item("Counted Sauce", [area1]);
    await count(area1, [{ itemId: kept, qty: { each: 10 } }, { itemId: other, qty: { each: 4 } }]);
    await count(area1, [{ itemId: other, qty: { each: 3 } }]); // "Skipped Sauce" left blank
    expect(await onHand(kept)).toMatchObject({ onHand: 10, counted: true });
    expect(await onHand(other)).toMatchObject({ onHand: 3 });
  });

  it("an item kept in two areas does not have a delivery added twice", async () => {
    const both = await item("Two Shelf Buns", [area1, area2]);
    const si = await product(both, "TSB-1");
    await count(area1, [{ itemId: both, qty: { each: 5 } }]);
    await deliver([{ supplierItemId: si, qtyReceived: 1 }]); // 10 each, put away before the second shelf is counted
    await count(area2, [{ itemId: both, qty: { each: 13 } }]);
    expect((await onHand(both)).onHand).toBe(18);
    await deliver([{ supplierItemId: si, qtyReceived: 1 }]);
    expect((await onHand(both)).onHand).toBe(28);
  });

  it("a count made offline is dated when it was counted, not when it reached the server", async () => {
    const early = await item("Early Count Rolls", [area1]);
    const si = await product(early, "ECR-1");
    await deliver([{ supplierItemId: si, qtyReceived: 2 }]); // arrives now
    // Counted two hours ago (before the delivery), synced only now: the delivery must still be added.
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    const saved = await count(area1, [{ itemId: early, qty: { each: 6 } }], twoHoursAgo);
    expect((await onHand(early)).onHand).toBe(26);
    const at = (await conn.query(`select submitted_at from stock_count where id = $1`, [saved.id])).rows[0].submitted_at as Date;
    expect(Math.abs(new Date(at).getTime() - Date.parse(twoHoursAgo))).toBeLessThan(2000);
    // A time in the future, or nonsense, is ignored.
    const future = await count(area1, [{ itemId: early, qty: { each: 1 } }], new Date(Date.now() + 86_400_000).toISOString());
    const futureAt = (await conn.query(`select submitted_at from stock_count where id = $1`, [future.id])).rows[0].submitted_at as Date;
    expect(new Date(futureAt).getTime()).toBeLessThanOrEqual(Date.now() + 2000);
  });
});

describe("receiving", () => {
  it("the same delivery sent twice (a double tap) is stored once", async () => {
    const it1 = await item("Double Tap Cups", [area1]);
    const si = await product(it1, "DTC-1");
    const clientId = crypto.randomUUID();
    const first = await deliver([{ supplierItemId: si, qtyReceived: 3 }], clientId);
    const second = await deliver([{ supplierItemId: si, qtyReceived: 3 }], clientId);
    expect(second).toBe(first);
    expect((await onHand(it1)).onHand).toBe(30);
  });

  it("an order cannot be received twice, a blank amount is refused, and short without a tick still alerts", async () => {
    const it1 = await item("Order Test Lids", [area1]);
    const si = await product(it1, "OTL-1");
    const o = await order([{ supplierItemId: si, qty: 4 }]);
    const line = (qtyReceived: number | null) => [{ supplierItemId: si, orderLineId: o.lines[0].id, qtyReceived }];
    const receive = (qtyReceived: number | null) => run((q) => submitReceipt(q, site, { supplierId, orderId: o.id, userId: me, receiverName: "Pat", lines: line(qtyReceived) }));

    await expect(receive(null)).rejects.toThrow(/0 if none came/);
    const before = (await conn.query(`select count(*)::int as n from alert where type = 'shortage'`)).rows[0].n;
    await receive(3); // one short, nobody picked "Short"
    expect((await conn.query(`select count(*)::int as n from alert where type = 'shortage'`)).rows[0].n).toBe(before + 1);
    await expect(receive(4)).rejects.toThrow(/already been received/);
    expect((await conn.query(`select count(*)::int as n from receipt where purchase_order_id = $1 and status = 'submitted'`, [o.id])).rows[0].n).toBe(1);
    // The database itself refuses a second submitted receipt for the order.
    await expect(
      conn.query(`insert into receipt (location_id, supplier_id, purchase_order_id, status) values ($1, $2, $3, 'submitted')`, [site, supplierId, o.id]),
    ).rejects.toThrow();
  });

  it("a refused per-lb product is credited at lb x price, and a refused line with no order keeps its amount", async () => {
    const chicken = await run((q) => saveItem(q, site, { name: "Review Chicken", costGroup: "food", isCatchWeight: true, units: [{ unit: "lb", factor: 1 }], areaIds: [area1], reviewed: true }));
    const chickenSi = await product(chicken!, "RCH-40", { unitsPerPack: 40, pricedBy: "weight", price: 2.15 });
    const o = await order([{ supplierItemId: chickenSi, qty: 2 }]);
    await run((q) =>
      submitReceipt(q, site, { supplierId, orderId: o.id, userId: me, receiverName: "Pat", lines: [{ supplierItemId: chickenSi, orderLineId: o.lines[0].id, qtyReceived: 2, problem: "refused" }] }),
    );
    const boxes = await item("Review Boxes", [area1]);
    const boxesSi = await product(boxes, "RBX-1"); // $10 a pack
    await deliver([{ supplierItemId: boxesSi, qtyReceived: 3, problem: "refused" }]);

    const credits = (await conn.query(
      `select si.supplier_code_normalized as code, c.qty::float8 as qty, c.amount::float8 as amount
       from credit c join receipt_line rl on rl.id = c.receipt_line_id join supplier_item si on si.id = rl.supplier_item_id
       where si.id = any($1::uuid[])`,
      [[chickenSi, boxesSi]],
    )).rows;
    expect(credits.find((c) => c.code === "RCH40")).toMatchObject({ qty: 2, amount: 172 }); // 2 x 40 lb x $2.15
    expect(credits.find((c) => c.code === "RBX1")).toMatchObject({ qty: 3, amount: 30 });
    expect((await onHand(boxes)).onHand).toBe(0); // refused never enters stock
  });
});

describe("invoices", () => {
  const read = (number: string, date: string, lines: { code: string; qty: number; price: number }[]) => {
    const body = lines.map((l) => ({ type: "item" as const, code: l.code, description: `${l.code} product`, pack: null, qty: l.qty, unit: "CS", unit_price: l.price, line_total: l.qty * l.price }));
    const total = body.reduce((n, l) => n + l.line_total, 0);
    return { is_invoice: true, supplier_name: "Review Test Foods", supplier_address: null, supplier_phone: null, invoice_number: number, invoice_date: date, subtotal: total, tax: null, total, lines: body };
  };

  it("the same product billed on two lines is only matched once against the delivery", async () => {
    // Its own supplier, so the one delivery is the only candidate for the invoice.
    const bakery = (await run((q) => saveSupplier(q, site, { name: "Northgate Bread Co", orderDays: [], active: true })))!;
    const it1 = await item("Twice Billed Wraps", [area1]);
    const si = (await run((q) => saveSupplierItem(q, site, { itemId: it1, supplierId: bakery, code: "TBW-1", description: "TBW-1 product", unitsPerPack: 10, pricedBy: "pack", price: 10 })))!;
    await run((q) => submitReceipt(q, site, { supplierId: bakery, orderId: null, userId: me, receiverName: "Pat", lines: [{ supplierItemId: si, qtyReceived: 2 }] }));
    const today = new Date().toISOString().slice(0, 10);
    const twice = { ...read("RV-1", today, [{ code: "TBW-1", qty: 2, price: 10 }, { code: "TBW-1", qty: 2, price: 10 }]), supplier_name: "Northgate Bread Co" };
    const id = await run((q) => createInvoice(q, site, { read: twice }));
    const inv = (await run((q) => getInvoice(q, site, id)))!;
    expect(inv.receiptId).not.toBeNull();
    expect(inv.lines.map((l) => l.threeWay)).toEqual(["ok", "billed_not_received"]);
    expect(inv.lines[1].creditQty).toBe(2);
    expect(inv.status).not.toBe("posted");
  });

  it("an older invoice posted late does not roll the current price back", async () => {
    const it1 = await item("Late Invoice Oil", [area1]);
    const si = await product(it1, "LIO-1");
    const post = async (number: string, date: string, price: number) => {
      const id = await run((q) => createInvoice(q, site, { read: read(number, date, [{ code: "LIO-1", qty: 1, price }]) }));
      const inv = (await run((q) => getInvoice(q, site, id)))!;
      if (inv.status !== "posted") await run((q) => postInvoice(q, site, id));
    };
    const price = async () => (await conn.query(`select last_price::float8 as p from supplier_item where id = $1`, [si])).rows[0].p;
    await post("RV-NEW", "2026-11-20", 12);
    expect(await price()).toBe(12);
    await post("RV-OLD", "2026-11-10", 9);
    expect(await price()).toBe(12);
    // Both prices are still in the history.
    expect((await conn.query(`select count(*)::int as n from price_history where supplier_item_id = $1 and source = 'invoice'`, [si])).rows[0].n).toBe(2);
    expect(await run((q) => listCredits(q, site))).toBeDefined();
  });
});

describe("a new item from an invoice line", () => {
  it("adds the product (and an unreviewed item) from the line, matches it, and remembers the match", async () => {
    const mill = (await run((q) => saveSupplier(q, site, { name: "Harbor Mill Flour", orderDays: [], active: true })))!;
    const today = new Date().toISOString().slice(0, 10);
    const read = (number: string) => ({
      is_invoice: true, supplier_name: "Harbor Mill Flour", supplier_address: null, supplier_phone: null, invoice_number: number, invoice_date: today,
      subtotal: 48, tax: null, total: 48,
      lines: [{ type: "item" as const, code: "HMF-50", description: "Bread flour 50 lb", pack: "1/50 LB", qty: 2, unit: "CS", unit_price: 24, line_total: 48 }],
    });
    const id = await run((q) => createInvoice(q, site, { read: read("HM-1") }));
    const before = (await run((q) => getInvoice(q, site, id)))!;
    expect(before.supplierId).toBe(mill);
    expect(before.lines[0].supplierItemId).toBeNull();
    const lineId = before.lines[0].id;

    const input = { name: "Bread Flour", costGroup: "food", unit: "lb", unitsPerPack: 50 };
    await expect(run((q) => addProductFromLine(q, site, id, lineId, { ...input, unitsPerPack: 0 }))).rejects.toThrow(/pack/);
    await expect(run((q) => addProductFromLine(q, site, id, lineId, { ...input, unit: "handful" }))).rejects.toThrow();
    await expect(withUser(conn, ids.counterA, (q) => addProductFromLine(q, site, id, lineId, input))).rejects.toThrow();
    await run((q) => addProductFromLine(q, site, id, lineId, input));

    const after = (await run((q) => getInvoice(q, site, id)))!;
    expect(after.lines[0]).toMatchObject({ itemName: "Bread Flour", convertedQty: 100 });
    const made = (await conn.query(`select i.reviewed, si.supplier_code, si.units_per_pack::float8 as upp from supplier_item si join item i on i.id = si.item_id where si.id = $1`, [after.lines[0].supplierItemId])).rows[0];
    expect(made).toMatchObject({ reviewed: false, supplier_code: "HMF-50", upp: 50 });
    // The next invoice from this supplier matches without anyone touching it.
    const nextId = await run((q) => createInvoice(q, site, { read: { ...read("HM-2"), invoice_date: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) } }));
    const next = (await run((q) => getInvoice(q, site, nextId)))!;
    expect(next.lines[0].supplierItemId).toBe(after.lines[0].supplierItemId);
  });
});

describe("credits by hand", () => {
  it("a buyer can add a credit for damaged goods; a receiver cannot; it needs an amount and a note", async () => {
    const good = { supplierId, reason: "damaged", amount: 18.5, qty: 2, note: "2 cases crushed" };
    await expect(run((q) => addCredit(q, site, { ...good, amount: 0 }))).rejects.toThrow(/amount/);
    await expect(run((q) => addCredit(q, site, { ...good, note: " " }))).rejects.toThrow(/note/);
    await expect(run((q) => addCredit(q, site, { ...good, reason: "refused" }))).rejects.toThrow(/reason/);
    await expect(run((q) => addCredit(q, site, { ...good, supplierId: crypto.randomUUID() }))).rejects.toThrow(/supplier/);
    const id = await run((q) => addCredit(q, site, good));
    expect((await run((q) => listCredits(q, site))).find((c) => c.id === id)).toMatchObject({ reason: "damaged", amount: 18.5, status: "open", note: "2 cases crushed" });
    await expect(withUser(conn, ids.counterA, (q) => addCredit(q, site, good))).rejects.toThrow();
  });
});

describe("daily use from counts", () => {
  it("is (opening count + deliveries since - latest count) / days, and needs a week between counts", async () => {
    await run((q) => saveArea(q, site, { name: "Usage Test Shelf", sortOrder: 70, active: true }));
    const area = (await run((q) => listAreas(q, site))).find((a) => a.name === "Usage Test Shelf")!.id;
    const fries = await item("Usage Fries", [area]);
    const si = await product(fries, "UFR-1");
    const line = async () => (await run((q) => getOrderPlan(q, site, supplierId)))!.lines.find((l) => l.supplierItemId === si)!;

    const opening = await count(area, [{ itemId: fries, qty: { each: 100 } }]);
    const delivery = await deliver([{ supplierItemId: si, qtyReceived: 1 }]); // 10 each
    // Move the opening count back 10 days and the delivery back 5 (test set-up only).
    await conn.query("set session_replication_role = replica");
    await conn.query(`update stock_count set submitted_at = now() - interval '10 days' where id = $1`, [opening.id]);
    await conn.query(`update receipt set received_at = now() - interval '5 days' where id = $1`, [delivery]);
    await conn.query("set session_replication_role = origin");
    expect((await line()).usageFrom).not.toBe("counts"); // one count is not enough

    await count(area, [{ itemId: fries, qty: { each: 40 } }]);
    const now = await line();
    // 100 + 10 - 40 = 70 used over 10 days.
    expect(now.usageFrom).toBe("counts");
    expect(now.usagePerDay).toBeCloseTo(7, 1);
    expect(now.daysLeft).toBeCloseTo(5.7, 1);
  });

  it("weekly food cost is stock at the start + deliveries - stock now, over sales", async () => {
    // Only "Usage Fries" was counted more than a week ago: 100 then, 10 delivered, 40 now, at $1 each.
    for (let d = 0; d < 7; d++) {
      const date = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
      await run((q) => saveSalesDay(q, site, date, 100));
    }
    const week = await run((q) => getWeeklyFoodCost(q, site));
    expect(week).toMatchObject({ itemsIncluded: 1, opening: 100, received: 10, closing: 40, used: 70, itemsOver: [] });
    expect(week.itemsLeftOut).toBeGreaterThan(0);
    expect(week.sales).toBeGreaterThanOrEqual(600); // 6 or 7 of those days, depending on the hour the test runs
    expect(week.pct).toBeGreaterThan(9);
    expect(week.pct).toBeLessThan(12);
  });
});

describe("smaller review items", () => {
  it("cold food accepted above 41F raises a warm-delivery alert", async () => {
    const milk = (await run((q) => saveItem(q, site, { name: "Review Milk", costGroup: "food", requiresTemperature: true, units: [{ unit: "each", factor: 1 }], areaIds: [area1], reviewed: true })))!;
    const si = await product(milk, "RMK-1");
    await run((q) => submitReceipt(q, site, { supplierId, orderId: null, userId: me, receiverName: "Pat", lines: [{ supplierItemId: si, qtyReceived: 1, temperatureF: 38 }] }));
    const count = async () => (await run((q) => listAlerts(q, site))).filter((a) => a.type === "warm_delivery").length;
    expect(await count()).toBe(0);
    await run((q) => submitReceipt(q, site, { supplierId, orderId: null, userId: me, receiverName: "Pat", lines: [{ supplierItemId: si, qtyReceived: 1, temperatureF: 47 }] }));
    expect(await count()).toBe(1);
  });

  it("counters cannot read invoices or credits; buyers can", async () => {
    expect((await run((q) => listCredits(q, site))).length).toBeGreaterThan(0);
    expect(await withUser(conn, ids.counterA, (q) => listCredits(q, site))).toEqual([]);
    const seen = await withUser(conn, ids.counterA, (q) => q.query("select count(*)::int as n from invoice"));
    expect((seen.rows[0] as { n: number }).n).toBe(0);
  });

  it("an order can be changed until it is sent", async () => {
    const a = await item("Edit Order Salt", [area1]);
    const b = await item("Edit Order Pepper", [area1]);
    const sa = await product(a, "EOS-1");
    const sb = await product(b, "EOP-1");
    const o = await run((q) => createOrder(q, site, { supplierId, lines: [{ supplierItemId: sa, qty: 2 }, { supplierItemId: sb, qty: 1 }] }));
    const lines = (await run((q) => getOrder(q, site, o.id)))!.lines;
    const salt = lines.find((l) => l.supplierItemId === sa)!;
    const pepper = lines.find((l) => l.supplierItemId === sb)!;
    await run((q) => updateOrderLines(q, site, o.id, [{ lineId: salt.id, qty: 5 }, { lineId: pepper.id, qty: 0 }]));
    const after = (await run((q) => getOrder(q, site, o.id)))!;
    expect(after.lines.map((l) => [l.itemName, l.qty])).toEqual([["Edit Order Salt", 5]]);
    await expect(run((q) => updateOrderLines(q, site, o.id, [{ lineId: salt.id, qty: 0 }]))).rejects.toThrow(/at least one item/);
    await expect(withUser(conn, ids.counterA, (q) => updateOrderLines(q, site, o.id, [{ lineId: salt.id, qty: 9 }]))).rejects.toThrow();
    // Items can be put on, the date and note changed; a product already on the order is changed in place.
    await run((q) => editOrder(q, site, o.id, { add: [{ supplierItemId: sb, qty: 3 }, { supplierItemId: sa, qty: 4 }], expectedDate: "2027-01-05", notes: " Back door " }));
    const edited = (await run((q) => getOrder(q, site, o.id)))!;
    expect(edited.lines.map((l) => [l.itemName, l.qty])).toEqual([["Edit Order Pepper", 3], ["Edit Order Salt", 4]]);
    expect(edited.expectedIso).toBe("2027-01-05");
    expect(edited.notes).toBe("Back door");
    await expect(run((q) => editOrder(q, site, o.id, { add: [{ supplierItemId: "00000000-0000-4000-8000-000000000000", qty: 1 }] }))).rejects.toThrow(/does not belong/);
    await expect(run((q) => editOrder(q, site, o.id, { expectedDate: "next week" }))).rejects.toThrow(/not valid/);
    await run((q) => markOrderSent(q, site, o.id, "email"));
    await expect(run((q) => updateOrderLines(q, site, o.id, [{ lineId: salt.id, qty: 9 }]))).rejects.toThrow(/already gone/);
  });
});

describe("one order sheet across every supplier", () => {
  it("lists what needs ordering first and makes one order per supplier", async () => {
    const dairy = (await run((q) => saveSupplier(q, site, { name: "Sheet Test Dairy", orderDays: [], active: true })))!;
    const paper = (await run((q) => saveSupplier(q, site, { name: "Sheet Test Paper", orderDays: [], active: true })))!;
    const cream = await item("Sheet Cream", [area1], { par: 30 });
    const cups = await item("Sheet Cups", [area1], { par: 5 });
    const sell = (itemId: string, supplier: string, code: string) =>
      run((q) => saveSupplierItem(q, site, { itemId, supplierId: supplier, code, description: code + " product", unitsPerPack: 10, pricedBy: "pack", price: 10 })) as Promise<string>;
    const creamSi = await sell(cream, dairy, "SC-1");
    const cupsSi = await sell(cups, paper, "SP-1");
    await count(area1, [{ itemId: cream, qty: { each: 4 } }, { itemId: cups, qty: { each: 50 } }]);

    // The same cream is also sold by the paper supplier, in bigger packs and cheaper per unit.
    const creamBulk = await run((q) => saveSupplierItem(q, site, { itemId: cream, supplierId: paper, code: "SC-BULK", description: "Cream bulk", unitsPerPack: 20, pricedBy: "pack", price: 16 })) as string;

    const sheet = await run((q) => getOrderSheetAll(q, site));
    const creamRow = sheet.items.find((i) => i.itemId === cream)!;
    const cupsRow = sheet.items.find((i) => i.itemId === cups)!;
    // One row per item, however many suppliers sell it. The need is worked out first: 26 short of par.
    expect(sheet.items.filter((i) => i.itemId === cream)).toHaveLength(1);
    expect(creamRow).toMatchObject({ onHand: 4, par: 30 });
    expect(creamRow.needQty).toBeGreaterThanOrEqual(26);
    // Then where to buy it: each supplier with its own pack count and price per unit.
    expect(creamRow.options.map((o) => [o.supplierName, o.packs, o.perUnit, o.cheapest])).toEqual([
      ["Sheet Test Paper", 2, 0.8, true],
      ["Sheet Test Dairy", 3, 1, false],
    ]);
    expect(creamRow.options.filter((o) => o.usual)).toHaveLength(1);
    expect(creamBulk).toBeTruthy();
    expect(cupsRow.needQty).toBe(0);
    expect(sheet.items.indexOf(creamRow)).toBeLessThan(sheet.items.indexOf(cupsRow));

    await expect(run((q) => createOrdersFromSheet(q, site, []))).rejects.toThrow(/at least one item/);
    await expect(withUser(conn, ids.counterA, (q) => createOrdersFromSheet(q, site, [{ supplierItemId: creamSi, qty: 1 }]))).rejects.toThrow();
    const made = await run((q) => createOrdersFromSheet(q, site, [{ supplierItemId: creamSi, qty: 3 }, { supplierItemId: cupsSi, qty: 2 }]));
    expect(made.map((o) => o.supplierName)).toEqual(["Sheet Test Dairy", "Sheet Test Paper"]);
    const first = (await run((q) => getOrder(q, site, made[0].id)))!;
    expect(first.lines.map((l) => [l.itemName, l.qty])).toEqual([["Sheet Cream", 3]]);
    expect(first.expectedDate).not.toBeNull();
    // What is now on order is not suggested again.
    expect((await run((q) => getOrderSheetAll(q, site))).items.find((i) => i.itemId === cream)!.needQty).toBe(0);
  });
});

describe("paid reads are capped per location per day", () => {
  it("allows reads up to the limit, then refuses; a counter cannot use any", async () => {
    expect(await run((q) => claimRead(q, site, "invoice", 2))).toBe(true);
    expect(await run((q) => claimRead(q, site, "catalog", 2))).toBe(true);
    expect(await run((q) => claimRead(q, site, "invoice", 2))).toBe(false);
    // Yesterday's reads do not count.
    await conn.query(`update ai_read set created_at = now() - interval '25 hours' where location_id = $1`, [site]);
    expect(await run((q) => claimRead(q, site, "invoice", 2))).toBe(true);
    await expect(withUser(conn, ids.counterA, (q) => claimRead(q, site, "invoice", 99))).rejects.toThrow();
  });
});

describe("walk order", () => {
  it("the count sheet follows the order set for the area, and a counter cannot change it", async () => {
    await run((q) => saveArea(q, site, { name: "Walk Test Shelf", sortOrder: 60, active: true }));
    const area = (await run((q) => listAreas(q, site))).find((a) => a.name === "Walk Test Shelf")!.id;
    const a = await item("Walk Apples", [area]);
    const b = await item("Walk Bananas", [area]);
    const c = await item("Walk Cherries", [area]);
    expect((await run((q) => getCountSheet(q, site, area))).map((i) => i.name)).toEqual(["Walk Apples", "Walk Bananas", "Walk Cherries"]);
    expect(await run((q) => saveWalkOrder(q, site, area, [{ itemId: c, position: 1 }, { itemId: a, position: 2 }, { itemId: b, position: 2 }]))).toBe(true);
    expect((await run((q) => getCountSheet(q, site, area))).map((i) => i.name)).toEqual(["Walk Cherries", "Walk Apples", "Walk Bananas"]);
    expect((await run((q) => listWalkOrder(q, site, area))).map((i) => i.itemId)).toEqual([c, a, b]);
    expect(await withUser(conn, ids.counterA, (q) => saveWalkOrder(q, site, area, [{ itemId: a, position: 1 }]))).toBe(false);
  });
});

describe("demo lock-down", () => {
  it("nobody can add people to a demo location, see who else is in it, or flip a real location to demo", async () => {
    await openDemo(conn, ids.buyerA);
    const demo = await openDemo(conn, me);
    const id = demo[0].id;
    expect((await run((q) => getSite(q, id)))!.isAdmin).toBe(true);
    await expect(run((q) => grantRole(q, id, "outsider@example.com", "admin"))).rejects.toThrow(/demo location/);
    const people = await run((q) => listSiteRoles(q, id));
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((p) => p.userId === me)).toBe(true);
    await expect(run((q) => q.query(`update location set is_demo = true where id = $1`, [site]))).rejects.toThrow(/cannot be changed/);
    // A switched-off location is no longer reachable.
    await conn.query(`update location set active = false where id = $1`, [id]);
    expect(await run((q) => getSite(q, id))).toBeNull();
  }, 120_000);
});
