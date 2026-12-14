import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { fromMarketMan } from "@/lib/catalog/wizard";
import {
  createImport,
  discardImport,
  finishImport,
  getImport,
  includeMatchingItems,
  listDraftImports,
  listKinds,
  listStagedAreas,
  listStagedItems,
  listStagedProducts,
  listStagedSuppliers,
  reviewImport,
  saveKinds,
  saveStagedItems,
  saveStagedProducts,
  saveStagedSuppliers,
} from "@/lib/catalog/wizard-data";
import { withUser, type Queryable } from "@/lib/db";
import { sample } from "@/lib/catalog/wizard-fixture";
import { createTestDb, ids } from "./helpers";

// The import wizard holds an upload while a person checks it. The rules that matter: nothing
// reaches the catalog before the last step, what is saved is what comes in, and other sites
// and other roles cannot see or touch it.

let db: PGlite;
let conn: Queryable;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
const count = async (table: string) => Number((await db.query<{ n: string }>(`select count(*) as n from ${table} where location_id = $1`, [ids.siteA])).rows[0].n);
const all = { filter: "all", search: "", category: null, page: 1 } as const;
let importId: string;
let before: { items: number; suppliers: number; products: number };

beforeAll(async () => {
  db = await createTestDb();
  conn = { query: (text, params) => db.query(text, params as never[]) };
  before = { items: await count("item"), suppliers: await count("supplier"), products: await count("supplier_item") };
}, 60_000);

describe("import wizard", () => {
  it("holds an upload without touching the catalog", async () => {
    importId = await as(ids.managerA, (q) => createImport(q, ids.siteA, "marketman", fromMarketMan(sample())));
    expect(await count("item")).toBe(before.items);
    expect(await count("supplier")).toBe(before.suppliers);
    const drafts = await as(ids.managerA, (q) => listDraftImports(q, ids.siteA));
    expect(drafts).toMatchObject([{ id: importId, source: "marketman", status: "draft", items: 4 }]);
  });

  it("is hidden from counters and from other sites", async () => {
    expect(await as(ids.counterA, (q) => getImport(q, ids.siteA, importId))).toBeNull();
    expect(await as(ids.buyerB, (q) => getImport(q, ids.siteA, importId))).toBeNull();
    await expect(as(ids.counterA, (q) => createImport(q, ids.siteA, "marketman", fromMarketMan(sample())))).rejects.toThrow();
    await expect(as(ids.buyerB, (q) => finishImport(q, ids.siteA, importId, { openingStock: false }))).rejects.toThrow("not found");
  });

  it("shows each supplier with what is missing, and keeps what is filled in", async () => {
    const list = await as(ids.managerA, (q) => listStagedSuppliers(q, ids.siteA, importId));
    const paper = list.find((s) => s.data.name === "Example Paper")!;
    expect(paper).toMatchObject({ include: true, products: 1, alreadyHere: false, missing: ["how orders are sent", "order days"] });
    await expect(
      as(ids.managerA, (q) => saveStagedSuppliers(q, ids.siteA, importId, [{ id: paper.id, include: true, ...paper.data, email: "not-an-email" }])),
    ).rejects.toThrow("not an email");
    await as(ids.managerA, (q) =>
      saveStagedSuppliers(q, ids.siteA, importId, [{ id: paper.id, include: true, ...paper.data, name: "Example Paper Co", orderMethod: "sms", orderDays: [1, 3], cutoffTime: "16:00", minimumOrder: 100 }]),
    );
    const after = (await as(ids.managerA, (q) => listStagedSuppliers(q, ids.siteA, importId))).find((s) => s.id === paper.id)!;
    expect(after.missing).toEqual([]);
    expect(after.data).toMatchObject({ name: "Example Paper Co", orderMethod: "sms", orderDays: [1, 3], cutoffTime: "16:00", minimumOrder: 100 });
    expect((await as(ids.managerA, (q) => getImport(q, ids.siteA, importId)))?.progress).toEqual({ suppliers: true });
  });

  it("will not finish while a kind is still a guess", async () => {
    const review = await as(ids.managerA, (q) => reviewImport(q, ids.siteA, importId));
    expect(review).toMatchObject({ items: 4, itemsLeftOut: 2, itemsUnconfirmed: 4, areas: 2, productsNoPack: 2 });
    await expect(as(ids.managerA, (q) => finishImport(q, ids.siteA, importId, { openingStock: false }))).rejects.toThrow("Kinds");
    expect(await count("item")).toBe(before.items);
  });

  it("sets the kind for a whole category and renames a storage area", async () => {
    const kinds = await as(ids.managerA, (q) => listKinds(q, importId));
    expect(kinds.map((k) => [k.category, k.items, k.costGroup])).toEqual([["Breads", 1, "food"], ["Drinks", 1, "beverage"], ["Meat", 1, "food"], ["Paper Goods", 1, "packaging"]]);
    const areas = await as(ids.managerA, (q) => listStagedAreas(q, importId));
    expect(areas.map((a) => [a.data.name, a.items])).toEqual([["Dry store", 2], ["Walk-in", 2]]);
    await expect(as(ids.managerA, (q) => saveKinds(q, ids.siteA, importId, { kinds: [{ category: "Breads", costGroup: "bread", all: true }], areas: [] }))).rejects.toThrow("Choose");
    await as(ids.managerA, (q) =>
      saveKinds(q, ids.siteA, importId, {
        kinds: kinds.map((k) => ({ category: k.category, costGroup: k.category === "Paper Goods" ? "supplies" : k.costGroup, all: true })),
        areas: areas.map((a) => ({ id: a.id, include: true, name: a.data.name === "Dry store" ? "Dry storage" : a.data.name })),
      }),
    );
    expect((await as(ids.managerA, (q) => reviewImport(q, ids.siteA, importId))).itemsUnconfirmed).toBe(0);
  });

  it("lists items by what they are missing, and saves edits", async () => {
    const needs = await as(ids.managerA, (q) => listStagedItems(q, importId, { ...all, filter: "needs" }));
    // Cola has no storage area; Chuck's products have no pack size but still count as a supplier.
    expect(needs.items.map((i) => [i.data.name, i.missing])).toEqual([["Cola Cans", ["no storage area"]]]);
    const out = await as(ids.managerA, (q) => listStagedItems(q, importId, { ...all, filter: "out" }));
    expect(out.items.map((i) => i.data.name)).toEqual(["burger buns", "Label Printer"]);
    const cola = needs.items[0];
    const dry = (await as(ids.managerA, (q) => listStagedAreas(q, importId))).find((a) => a.data.name === "Dry storage")!;
    await expect(
      as(ids.managerA, (q) => saveStagedItems(q, ids.siteA, importId, [{ id: cola.id, include: true, name: "Cola Cans", costGroup: "beverage", unit: "each", par: 10, min: 20, areas: [] }])),
    ).rejects.toThrow("minimum");
    await as(ids.managerA, (q) =>
      saveStagedItems(q, ids.siteA, importId, [{ id: cola.id, include: true, name: "Cola Cans 12oz", costGroup: "beverage", unit: "EA", par: 72, min: 24, areas: [dry.ref, "made-up"] }]),
    );
    const saved = (await as(ids.managerA, (q) => listStagedItems(q, importId, { ...all, search: "cola" }))).items[0];
    expect(saved.data).toMatchObject({ name: "Cola Cans 12oz", unit: "each", par: 72, min: 24, areas: [dry.ref] });
    expect(saved.missing).toEqual([]);
  });

  it("ticks and unticks everything a search shows", async () => {
    const q1 = { ...all, filter: "out", search: "printer" } as const;
    expect(await as(ids.managerA, (q) => includeMatchingItems(q, ids.siteA, importId, q1, true))).toBe(1);
    expect((await as(ids.managerA, (q) => reviewImport(q, ids.siteA, importId))).items).toBe(5);
    expect(await as(ids.managerA, (q) => includeMatchingItems(q, ids.siteA, importId, { ...all, search: "printer" }, false))).toBe(1);
  });

  it("shows the pack sizes to check and takes the answers", async () => {
    const list = await as(ids.managerA, (q) => listStagedProducts(q, importId, { needsOnly: true, page: 1 }));
    expect(list.needing).toBe(3);
    expect(list.products.map((p) => [p.supplier, p.item, p.data.unitsPerPack])).toEqual([["Example Drinks", "Cola Cans 12oz", 24], ["Example Meats", "Chuck", null], ["Unlisted Butcher", "Chuck", null]]);
    const [cola, meats, butcher] = list.products;
    await as(ids.managerA, (q) =>
      saveStagedProducts(q, ids.siteA, importId, [
        { id: cola.id, include: true, code: "C24", unitsPerPack: 24, price: 16.99, pricedBy: "pack" },
        { id: meats.id, include: true, code: "CH1", unitsPerPack: 1, price: 9.5, pricedBy: "weight" },
        { id: butcher.id, include: false, code: "", unitsPerPack: null, price: null, pricedBy: "pack" },
      ]),
    );
    expect((await as(ids.managerA, (q) => listStagedProducts(q, importId, { needsOnly: true, page: 1 }))).needing).toBe(0);
  });

  it("shows a buyer the same review", async () => {
    const review = await as(ids.buyerA, (q) => reviewImport(q, ids.siteA, importId));
    expect(review).toMatchObject({ items: 4, suppliers: 5, itemsUnconfirmed: 0, productsNoPack: 0 });
  });

  it("brings in exactly what was ticked and checked, once", async () => {
    const summary = await as(ids.managerA, (q) => finishImport(q, ids.siteA, importId, { openingStock: false }));
    expect(summary).toMatchObject({ itemsAdded: 4, suppliersAdded: 5, productsAdded: 4, areasAdded: 1, productsLeftOut: 0 });
    expect(await count("item")).toBe(before.items + 4);
    expect(await count("supplier")).toBe(before.suppliers + 5);
    const paper = (await db.query(`select order_method, order_days, cutoff_time::text as cutoff, minimum_order::float as min, phone from supplier where location_id = $1 and name = 'Example Paper Co'`, [ids.siteA])).rows[0];
    expect(paper).toEqual({ order_method: "sms", order_days: [1, 3], cutoff: "16:00:00", min: 100, phone: "5550102" });
    const cola = (await db.query(
      `select i.cost_group, i.par::float as par, i.reviewed, (select array_agg(a.name order by a.name) from item_storage s join storage_area a on a.id = s.storage_area_id where s.item_id = i.id) as areas
       from item i where i.location_id = $1 and i.name = 'Cola Cans 12oz'`,
      [ids.siteA],
    )).rows[0];
    expect(cola).toEqual({ cost_group: "beverage", par: 72, reviewed: false, areas: ["Dry storage"] });
    const foil = (await db.query(`select cost_group from item where location_id = $1 and name = 'Foil Roll'`, [ids.siteA])).rows[0];
    expect(foil).toEqual({ cost_group: "supplies" });
    const chuck = (await db.query(
      `select s.name, si.units_per_pack::float as units, si.last_price::float as price, si.priced_by from supplier_item si join supplier s on s.id = si.supplier_id join item i on i.id = si.item_id
       where i.location_id = $1 and i.name = 'Chuck'`,
      [ids.siteA],
    )).rows;
    expect(chuck).toEqual([{ name: "Example Meats", units: 1, price: 9.5, priced_by: "weight" }]);
    // No opening stock was asked for.
    expect((await db.query(`select 1 from stock_count_line l join item i on i.id = l.item_id where i.location_id = $1 and i.name = 'Burger Buns'`, [ids.siteA])).rows).toEqual([]);

    const info = await as(ids.managerA, (q) => getImport(q, ids.siteA, importId));
    expect(info).toMatchObject({ status: "done", summary: { itemsAdded: 4 } });
    expect((await db.query(`select 1 from catalog_import_row where import_id = $1`, [importId])).rows).toEqual([]);
    await expect(as(ids.managerA, (q) => finishImport(q, ids.siteA, importId, { openingStock: false }))).rejects.toThrow("already finished");
  });

  it("a second import of the same file leaves what is there alone", async () => {
    const again = await as(ids.managerA, (q) => createImport(q, ids.siteA, "marketman", fromMarketMan(sample())));
    const suppliers = await as(ids.managerA, (q) => listStagedSuppliers(q, ids.siteA, again));
    // The paper supplier was renamed in the first run and the online shop was never ticked. A ticked supplier comes in even with no products.
    expect(suppliers.filter((s) => s.alreadyHere).map((s) => s.data.name)).toEqual(["Example Bakery", "Example Drinks", "Example Meats", "Unlisted Butcher"]);
    const review = await as(ids.managerA, (q) => reviewImport(q, ids.siteA, again));
    expect(review.itemsAlreadyHere).toBe(3); // Cola was renamed in the first run
    await as(ids.managerA, (q) => discardImport(q, ids.siteA, again));
    expect(await as(ids.managerA, (q) => listDraftImports(q, ids.siteA))).toEqual([]);
    expect(await count("item")).toBe(before.items + 4);
  });
});
