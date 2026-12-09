import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  approveOrder, getOrder, getSiteSummary, getSupplierMoney, listSupplierOrders, listAreas, listItems, markOrderSent, openSupplierOrder,
  saveArea, saveItem, saveSupplier, saveSupplierItem, submitCount, submitReceipt,
} from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import { createInvoice, getInvoice, listAlerts, listCredits, postInvoice, raiseDueAlerts } from "@/lib/invoices/data";
import { createOrdersFromSheet, getOrderSheetAll } from "@/lib/order-plan";
import { addRecipeLine, getFoodCost, getWeeklyFoodCost, listRecipes, saveRecipe, saveSalesDay } from "@/lib/recipes/data";
import { createPgTestDb, ids } from "./helpers";

// One product walked through the whole app, in the order a restaurant would do it:
// new item -> count -> order sheet -> order -> supplier opens the link -> delivery (one case
// short) -> invoice -> credit -> stock -> recipe cost -> food cost report. Synthetic data only.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
let conn: { query(text: string, params?: unknown[]): Promise<{ rows: Row[] }> } & Queryable;
let close: () => Promise<void>;
const me = ids.managerA;
const site = ids.siteA;
const run = <T>(fn: (q: Queryable) => Promise<T>) => withUser(conn, me, fn);
const today = new Date().toISOString().slice(0, 10);

let supplierId: string, areaId: string, patty: string, pattySi: string, clamshell: string, orderId: string, invoiceId: string;
const stock = async (id: string) => (await run((q) => listItems(q, site))).find((i) => i.id === id)!;
const sheetRow = async (id: string) => (await run((q) => getOrderSheetAll(q, site))).items.find((i) => i.itemId === id)!;

beforeAll(async () => {
  const db = await createPgTestDb();
  conn = db.conn as unknown as typeof conn;
  close = db.close;
  await conn.query(
    `insert into user_role (location_id, user_id, role) select $1, $2, r::public.app_role from unnest(array['admin','buyer','receiver','counter']) r`,
    [site, me],
  );
}, 60_000);
afterAll(async () => close?.());

describe("full cycle: new item to stock and reports", () => {
  it("1. a new supplier, storage area, items and where they are bought", async () => {
    supplierId = (await run((q) => saveSupplier(q, site, { name: "Cycle Farm Supply", orderDays: [], active: true })))!;
    await run((q) => saveArea(q, site, { name: "Cycle Walk-in", sortOrder: 90, active: true }));
    areaId = (await run((q) => listAreas(q, site))).find((a) => a.name === "Cycle Walk-in")!.id;
    patty = (await run((q) => saveItem(q, site, { name: "Cycle Brisket Patty", costGroup: "food", units: [{ unit: "each", factor: 1 }], areaIds: [areaId], par: 200, min: 50, reviewed: true })))!;
    clamshell = (await run((q) => saveItem(q, site, { name: "Cycle Clamshell", costGroup: "packaging", units: [{ unit: "each", factor: 1 }], areaIds: [areaId], par: 100, reviewed: true })))!;
    pattySi = (await run((q) => saveSupplierItem(q, site, { itemId: patty, supplierId, code: "CP-0040", description: "Brisket patty 6oz", packDescription: "40 EA", unitsPerPack: 40, pricedBy: "pack", price: 60 })))!;
    await run((q) => saveSupplierItem(q, site, { itemId: clamshell, supplierId, code: "CL-100", description: "Clamshell 6in", packDescription: "100 EA", unitsPerPack: 100, pricedBy: "pack", price: 20 }));

    // Nothing is counted yet, so nothing is suggested: the app does not guess.
    expect(await stock(patty)).toMatchObject({ counted: false, onHand: 0 });
    expect((await sheetRow(patty)).needQty).toBe(0);
  });

  it("2. the first count sets stock and shows what is below par", async () => {
    const before = (await run((q) => getSiteSummary(q, site))).belowPar;
    await run((q) => submitCount(q, site, { areaId, userId: me, clientId: crypto.randomUUID(), entries: [{ itemId: patty, qty: { each: 40 } }, { itemId: clamshell, qty: { each: 150 } }] }));
    expect(await stock(patty)).toMatchObject({ counted: true, onHand: 40 });
    expect((await run((q) => getSiteSummary(q, site))).belowPar).toBe(before + 1); // the patty, not the clamshell
  });

  it("3. the order sheet works out the need, then one order is made and sent", async () => {
    const row = await sheetRow(patty);
    expect(row.needQty).toBe(160); // par 200 - 40 on hand
    expect(row.options).toHaveLength(1);
    expect(row.options[0]).toMatchObject({ supplierName: "Cycle Farm Supply", packs: 4, perUnit: 1.5 });
    expect((await sheetRow(clamshell)).needQty).toBe(0);

    const made = await run((q) => createOrdersFromSheet(q, site, [{ supplierItemId: pattySi, qty: 4 }]));
    expect(made).toHaveLength(1);
    orderId = made[0].id;
    if (made[0].status === "pending_approval") expect(await run((q) => approveOrder(q, site, orderId))).toBe(true);
    expect(await run((q) => markOrderSent(q, site, orderId, "email"))).toBe(true);

    // What is on order counts toward the need, so it is not suggested twice.
    expect(await stock(patty)).toMatchObject({ onHand: 40, onOrder: 160 });
    expect((await sheetRow(patty)).needQty).toBe(0);
  });

  it("4. the supplier opens the order link: that order only, no prices, and we see it was opened", async () => {
    const order = (await run((q) => getOrder(q, site, orderId)))!;
    const view = (await openSupplierOrder(conn, order.trackingToken))!;
    expect(view.lines.map((l) => [l.code, l.qty])).toEqual([["CP-0040", 4]]);
    expect(JSON.stringify(view)).not.toMatch(/60|price/i);
    expect((await run((q) => getOrder(q, site, orderId)))!.openedAt).not.toBeNull();
  });

  it("5. the delivery arrives one case short: stock goes up by what came, the order closes, the buyer is told", async () => {
    const order = (await run((q) => getOrder(q, site, orderId)))!;
    await run((q) =>
      submitReceipt(q, site, {
        supplierId, orderId, userId: me, receiverName: "Pat", clientId: crypto.randomUUID(),
        lines: [{ supplierItemId: pattySi, orderLineId: order.lines[0].id, qtyReceived: 3, problem: "short", note: "one case missing" }],
      }),
    );
    expect(await stock(patty)).toMatchObject({ onHand: 160, onOrder: 0 }); // 40 + 3 x 40
    expect((await run((q) => getOrder(q, site, orderId)))!.status).toBe("received");
    expect((await run((q) => listAlerts(q, site))).some((a) => a.type === "shortage")).toBe(true);
  });

  it("6. the invoice bills all four cases: it is matched, the missing case becomes a credit, the price is recorded", async () => {
    invoiceId = await run((q) =>
      createInvoice(q, site, {
        read: {
          is_invoice: true, supplier_name: "Cycle Farm Supply", supplier_address: null, supplier_phone: null,
          invoice_number: "CFS-501", invoice_date: today, subtotal: 240, tax: null, total: 240,
          lines: [{ type: "item", code: "CP0040", description: "Brisket patty 6oz", pack: "40 EA", qty: 4, unit: "CS", unit_price: 60, line_total: 240 }],
        },
      }),
    );
    const inv = (await run((q) => getInvoice(q, site, invoiceId)))!;
    expect(inv.supplierId).toBe(supplierId);
    expect(inv.lines[0].supplierItemId).toBe(pattySi); // "CP0040" on paper = "CP-0040" in the catalog
    if (inv.status !== "posted") await run((q) => postInvoice(q, site, invoiceId));
    expect((await run((q) => getInvoice(q, site, invoiceId)))!.status).toBe("posted");

    const credit = (await run((q) => listCredits(q, site))).find((c) => c.supplierName === "Cycle Farm Supply")!;
    expect(credit).toMatchObject({ status: "open", qty: 1, amount: 60 });
    // Billing does not add stock: only the door does.
    expect((await stock(patty)).onHand).toBe(160);
  });

  it("7. the recipe's plate cost and the food cost report follow the invoice", async () => {
    const burger = (await run((q) => saveRecipe(q, site, { name: "Cycle Burger", isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 10, active: true })))!;
    await run((q) => addRecipeLine(q, site, burger, { source: `item:${patty}`, qty: 1, unit: "each" }));
    const recipe = (await run((q) => listRecipes(q, site))).find((r) => r.id === burger)!;
    expect(recipe.cost).toMatchObject({ cost: 1.5, complete: true }); // $60 / 40
    expect(recipe.costPct).toBe(15);

    await run((q) => saveSalesDay(q, site, today, 1200));
    const fc = await run((q) => getFoodCost(q, site, 14));
    // Four cases billed ($240) less the credit for the one that never came ($60).
    expect(fc).toMatchObject({ sales: 1200, foodCost: 180, pct: 15, salesDays: 1 });
    expect(fc.topSpend[0]).toMatchObject({ name: "Cycle Brisket Patty", spend: 180 }); // agrees with the headline
  });

  it("8. the next count corrects stock, and the checks that run on a timer do not fail", async () => {
    await run((q) => submitCount(q, site, { areaId, userId: me, clientId: crypto.randomUUID(), entries: [{ itemId: patty, qty: { each: 100 } }, { itemId: clamshell, qty: { each: 140 } }] }));
    expect((await stock(patty)).onHand).toBe(100);
    expect((await sheetRow(patty)).needQty).toBeGreaterThanOrEqual(100); // 100 short of par again
    await run((q) => raiseDueAlerts(q, site));
    const weekly = await run((q) => getWeeklyFoodCost(q, site));
    expect(weekly).toBeDefined();
    // The supplier page: their orders, what they billed, and the credit they owe.
    const theirs = await run((q) => listSupplierOrders(q, site, supplierId));
    expect(theirs.map((o) => [o.id, o.status, o.total])).toEqual([[orderId, "received", 240]]);
    expect(await run((q) => getSupplierMoney(q, site, supplierId))).toMatchObject({ spend30: 240, invoices30: 1, openCredits: 1, openCreditAmount: 60 });
    // A counter cannot see invoices, so sees no money.
    expect(await withUser(conn, ids.counterA, (q) => getSupplierMoney(q, site, supplierId))).toMatchObject({ spend30: 0, invoices30: 0, openCredits: 0 });
    const summary = await run((q) => getSiteSummary(q, site));
    expect(summary.openCredits).toBeGreaterThanOrEqual(1);
  });
});
