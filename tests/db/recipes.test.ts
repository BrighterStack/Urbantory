import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UserError, saveItem, saveSupplier, saveSupplierItem } from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import { createInvoice } from "@/lib/invoices/data";
import { addRecipeLine, getFoodCost, getMargins, listRecipes, syncMarginAlerts, removeRecipeLine, saveRecipe, saveSalesDay } from "@/lib/recipes/data";
import { createPgTestDb, ids } from "./helpers";

// Recipes, plate cost and food cost %, with the security rules on. Synthetic data only.

let conn: Queryable;
let close: () => Promise<void>;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
let bun: string;
let mayo: string;
let cup: string;
let bunSi: string;

beforeAll(async () => {
  const pg = await createPgTestDb();
  conn = pg.conn;
  close = pg.close;
  const supplierId = (await as(ids.buyerA, (q) => saveSupplier(q, ids.siteA, { name: "Recipe Test Supply", active: true })))!;
  const item = (name: string, costGroup: "food" | "packaging", units: { unit: string; factor: number }[]) =>
    as(ids.buyerA, (q) => saveItem(q, ids.siteA, { name, costGroup, reviewed: true, units, areaIds: [] })) as Promise<string>;
  bun = await item("Sesame Bun", "food", [{ unit: "each", factor: 1 }]);
  mayo = await item("Mayo", "food", [{ unit: "oz", factor: 1 }, { unit: "lb", factor: 16 }]);
  cup = await item("Paper Cup", "packaging", [{ unit: "each", factor: 1 }]);
  const si = (itemId: string, code: string, unitsPerPack: number, price: number) =>
    as(ids.buyerA, (q) => saveSupplierItem(q, ids.siteA, { itemId, supplierId, code, description: code, unitsPerPack, pricedBy: "pack", price })) as Promise<string>;
  bunSi = await si(bun, "SB1", 48, 24);
  await si(mayo, "MY1", 128, 12.8);
  await si(cup, "PC1", 1000, 50);
}, 60_000);

afterAll(async () => close?.());

describe("recipes", () => {
  let sauce: string;
  let burger: string;

  it("only a manager or admin can create recipes", async () => {
    await expect(as(ids.buyerA, (q) => saveRecipe(q, ids.siteA, { name: "Nope", isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 5, active: true }))).rejects.toThrow(
      /row-level security/,
    );
    sauce = (await as(ids.managerA, (q) => saveRecipe(q, ids.siteA, { name: "House Sauce", isSubRecipe: true, yieldQty: 32, yieldUnit: "oz", menuPrice: null, active: true })))!;
    burger = (await as(ids.managerA, (q) => saveRecipe(q, ids.siteA, { name: "Classic Burger", isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 8, active: true })))!;
    await expect(as(ids.managerA, (q) => saveRecipe(q, ids.siteA, { name: "Classic Burger", isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 8, active: true }))).rejects.toThrow(
      /already a recipe/,
    );
  });

  it("plate cost follows sub-recipes and uses the item's own units", async () => {
    await as(ids.managerA, (q) => addRecipeLine(q, ids.siteA, sauce, { source: `item:${mayo}`, qty: 2, unit: "LB" }));
    await as(ids.managerA, (q) => addRecipeLine(q, ids.siteA, burger, { source: `item:${bun}`, qty: 1, unit: "each" }));
    await as(ids.managerA, (q) => addRecipeLine(q, ids.siteA, burger, { source: `recipe:${sauce}`, qty: 1.5, unit: "" }));
    await expect(as(ids.managerA, (q) => addRecipeLine(q, ids.siteA, burger, { source: `item:${bun}`, qty: 1, unit: "cup" }))).rejects.toThrow(UserError);
    await expect(as(ids.managerA, (q) => addRecipeLine(q, ids.siteA, sauce, { source: `recipe:${sauce}`, qty: 1, unit: "" }))).rejects.toThrow(/contain itself/);

    const recipes = await as(ids.counterA, (q) => listRecipes(q, ids.siteA));
    const b = recipes.find((r) => r.id === burger)!;
    // bun 24/48 = 0.50; sauce = 2 lb mayo (32 oz x 0.10) / 32 oz = 0.10 per oz x 1.5 = 0.15
    expect(b.cost).toEqual({ batchCost: 0.65, cost: 0.65, complete: true, missing: [] });
    expect(b.costPct).toBe(8.1);
    expect(recipes.find((r) => r.id === sauce)!.cost.cost).toBe(0.1);
  });

  it("the plate cost moves when an invoice posts a new price", async () => {
    await conn.query(`update location set invoice_posting = 'auto_post_clean' where id = $1`, [ids.siteA]);
    await conn.query(
      `with r as (insert into receipt (location_id, supplier_id, status, receiver_name)
                  select location_id, supplier_id, 'draft', 'T' from supplier_item where id = $1 returning id, location_id)
       insert into receipt_line (location_id, receipt_id, supplier_item_id, qty_received) select location_id, id, $1, 2 from r`,
      [bunSi],
    );
    await conn.query(`update receipt set status = 'submitted', received_at = now() where receiver_name = 'T'`);
    const id = await as(ids.buyerA, (q) =>
      createInvoice(q, ids.siteA, {
        read: {
          is_invoice: true, supplier_name: "Recipe Test Supply", supplier_address: null, supplier_phone: null,
          invoice_number: "R-1", invoice_date: new Date().toISOString().slice(0, 10), subtotal: 50.4, tax: null, total: 50.4,
          lines: [{ type: "item", code: "SB1", description: "Sesame bun", pack: null, qty: 2, unit: "CS", unit_price: 25.2, line_total: 50.4 }],
        },
      }),
    );
    const status = await conn.query(`select status::text as status from invoice where id = $1`, [id]);
    expect((status.rows[0] as { status: string }).status).toBe("posted"); // +5% is under the 10% flag
    const b = (await as(ids.managerA, (q) => listRecipes(q, ids.siteA))).find((r) => r.id === burger)!;
    expect(b.cost.cost).toBe(0.675);
  });

  it("food cost % uses food purchases over sales and leaves out packaging", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await expect(as(ids.buyerA, (q) => saveSalesDay(q, ids.siteA, today, 504))).rejects.toThrow(/row-level security/);
    await as(ids.managerA, (q) => saveSalesDay(q, ids.siteA, today, 100));
    await as(ids.managerA, (q) => saveSalesDay(q, ids.siteA, today, 504)); // correcting the same day replaces it
    const fc = await as(ids.buyerA, (q) => getFoodCost(q, ids.siteA, 14));
    expect(fc).toMatchObject({ sales: 504, foodCost: 50.4, pct: 10, salesDays: 1 });
    expect(fc.days).toHaveLength(14);
    expect(fc.movers[0]).toMatchObject({ name: "Sesame Bun", changePct: 5 });
    expect(fc.topSpend[0]).toMatchObject({ name: "Sesame Bun", spend: 50.4 });
    await expect(as(ids.counterA, (q) => getFoodCost(q, ids.siteA, 14))).resolves.toMatchObject({ sales: 0 }); // counters cannot see sales
  });

  it("removing an ingredient changes the cost", async () => {
    const b = (await as(ids.managerA, (q) => listRecipes(q, ids.siteA))).find((r) => r.id === burger)!;
    const sauceLine = b.lines.find((l) => l.subRecipeId === sauce)!;
    expect(await as(ids.buyerA, (q) => removeRecipeLine(q, ids.siteA, burger, sauceLine.id))).toBe(false);
    expect(await as(ids.managerA, (q) => removeRecipeLine(q, ids.siteA, burger, sauceLine.id))).toBe(true);
    expect((await as(ids.managerA, (q) => listRecipes(q, ids.siteA))).find((r) => r.id === burger)!.cost.cost).toBe(0.525);
  });
});

describe("target margins", () => {
  const open = async () =>
    (await conn.query(`select payload from alert where location_id = $1 and type = 'margin_below_target' and resolved_at is null`, [ids.siteA])).rows as { payload: Record<string, unknown> }[];
  const burger = async () => (await as(ids.managerA, (q) => listRecipes(q, ids.siteA))).find((r) => r.name === "Classic Burger")!;
  const save = async (targetType: "pct" | "amount" | null, targetValue: number | null) => {
    const b = await burger();
    await as(ids.managerA, (q) => saveRecipe(q, ids.siteA, { id: b.id, name: b.name, isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 8, active: true, targetType, targetValue }));
  };

  it("no target, no alert", async () => {
    await as(ids.managerA, (q) => syncMarginAlerts(q, ids.siteA));
    expect(await open()).toHaveLength(0);
    const m = await as(ids.buyerA, (q) => getMargins(q, ids.siteA));
    expect(m.dishes[0]).toMatchObject({ name: "Classic Burger", target: null, below: false, suggestedPrice: null });
  });

  it("a dish below its own target is flagged with the price that fixes it, once", async () => {
    await save("amount", 7.9); // an $8 dish cannot keep $7.90
    const m = await as(ids.buyerA, (q) => getMargins(q, ids.siteA, { creep: true }));
    const d = m.dishes[0];
    expect(d.below).toBe(true);
    expect(d.target).toEqual({ type: "amount", value: 7.9, own: true });
    expect(d.suggestedPrice).toBeCloseTo(d.cost + 7.9, 1);
    expect(d.costBefore).not.toBeNull();
    await as(ids.buyerA, (q) => syncMarginAlerts(q, ids.siteA));
    await as(ids.buyerA, (q) => syncMarginAlerts(q, ids.siteA));
    const alerts = await open();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].payload).toMatchObject({ recipe_name: "Classic Burger", target_type: "amount", target: 7.9, menu_price: 8 });
  });

  it("the alert closes itself when the dish is back on target, and the site default applies when the dish has none", async () => {
    await save(null, null);
    await conn.query(`update location set target_margin_pct = 50 where id = $1`, [ids.siteA]);
    await as(ids.buyerA, (q) => syncMarginAlerts(q, ids.siteA));
    expect(await open()).toHaveLength(0);
    const d = (await as(ids.buyerA, (q) => getMargins(q, ids.siteA))).dishes[0];
    expect(d.target).toEqual({ type: "pct", value: 50, own: false });
    expect(d.below).toBe(false);
  });

  it("a counter cannot raise margin alerts", async () => {
    await conn.query(`update location set target_margin_pct = 99 where id = $1`, [ids.siteA]);
    await as(ids.counterA, (q) => syncMarginAlerts(q, ids.siteA));
    expect(await open()).toHaveLength(0);
    await conn.query(`update location set target_margin_pct = null where id = $1`, [ids.siteA]);
  });
});
