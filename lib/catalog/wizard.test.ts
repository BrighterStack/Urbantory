import { describe, expect, it } from "vitest";
import { fromMarketMan, fromSpreadsheet, guessCostGroup, itemMissing, sortMarketManFile, supplierMissing, time24, toImportRows, type MarketManFiles, type StagedRow } from "./wizard";
import { sample } from "./wizard-fixture";

const of = <K extends StagedRow["kind"]>(rows: StagedRow[], kind: K, ref: string) => rows.find((r) => r.kind === kind && r.ref === ref) as Extract<StagedRow, { kind: K }>;

describe("reading MarketMan's files", () => {
  it("tells the files apart by what is in them", () => {
    const into: MarketManFiles = {};
    const s = sample();
    expect([s.vendors, s.items, s.storage, s.prices].map((f) => sortMarketManFile(f, into))).toEqual([true, true, true, true]);
    expect(Object.keys(into).sort()).toEqual(["items", "prices", "storage", "vendors"]);
    expect(sortMarketManFile({ hello: 1 }, into)).toBe(false);
    expect(sortMarketManFile([1, 2], into)).toBe(false);
  });

  it("needs the items file", () => {
    expect(fromMarketMan({ vendors: sample().vendors }).rows).toEqual([]);
  });

  it("brings in by default only what the kitchen stocks", () => {
    const { rows, problems } = fromMarketMan(sample());
    expect(of(rows, "item", "i1").include).toBe(true);
    expect(of(rows, "item", "i3").include).toBe(false); // never counted, shelved or given a par
    expect(of(rows, "item", "i5").include).toBe(true); // has a par
    // Same name twice: the second waits for a person.
    expect(of(rows, "item", "i6").include).toBe(false);
    expect(problems.join(" ")).toContain("burger buns");
  });

  it("guesses the kind from the category, and says it is a guess", () => {
    const { rows } = fromMarketMan(sample());
    expect(of(rows, "item", "i1").data).toMatchObject({ costGroup: "food", groupGuessed: true, unit: "each", par: 96, areas: ["a71", "a72"], onHand: 40 });
    expect(of(rows, "item", "i2").data.costGroup).toBe("beverage");
    expect(of(rows, "item", "i4").data.costGroup).toBe("packaging");
    // No category: falls back to what the supplier mostly sells.
    expect(of(rows, "item", "i3").data.costGroup).toBe("supplies");
    expect(guessCostGroup("Produce")).toBe("food");
  });

  it("works out pack sizes from prices and flags the ones to check", () => {
    const { rows } = fromMarketMan(sample());
    expect(of(rows, "product", "p101").data).toMatchObject({ item: "i1", supplier: "v9001", code: "BN-12", unitsPerPack: 96, price: 48, check: null });
    // 16.99 / 0.70 = 24.27: a rounded per-can price, so 24, but a person should look.
    expect(of(rows, "product", "p102").data).toMatchObject({ unitsPerPack: 24, check: "Pack size worked out from the price. Check it." });
    // One supplier: the item's own price per unit gives the pack.
    expect(of(rows, "product", "p104").data).toMatchObject({ unitsPerPack: 1, check: null });
    // Two suppliers: the item's price per unit is only a hint, and 22.80 / 9.50 = 2.4 packs says nothing.
    expect(of(rows, "product", "p106").data).toMatchObject({ unitsPerPack: null, check: "No pack size." });
    expect(of(rows, "product", "p105").data).toMatchObject({ unitsPerPack: null, price: null, check: "No price, and no pack size." });
  });

  it("takes a hint from the item's price when several suppliers sell it, and flags it", () => {
    const files: MarketManFiles = {
      items: { fields: ["ItemID", "Name", "Category", "BOMPrice", "Par", "ItemMeasureTypeName"], rows: [[1, "Wings", "Meat", 2.14, 80, "lb"], [2, "Foil Pan", "Paper Goods", 1, 100, "EA"]] },
      prices: {
        fields: ["ItemID", "CatalogItemID", "CatalogItemName", "BarcodeVendor", "VendorID", "VendorName", "Price", "PriceViewPerItem"],
        rows: [[1, 11, "Wings fresh", "W1", 1, "A", 2.29, null], [1, 12, "Wings case", "W2", 2, "B", 85.6, null], [2, 21, "Pan 50/cs", "P1", 1, "A", 49.99, null], [2, 22, "Pan", "P2", 2, "B", 1.37, null]],
      },
    };
    const { rows } = fromMarketMan(files);
    const flagged = "Pack size worked out from the price. Check it.";
    // About the price of one lb: sold by weight.
    expect(of(rows, "product", "p11").data).toMatchObject({ unitsPerPack: 1, pricedBy: "weight", check: flagged });
    expect(of(rows, "product", "p12").data).toMatchObject({ unitsPerPack: 40, pricedBy: "pack", check: flagged });
    expect(of(rows, "product", "p21").data).toMatchObject({ unitsPerPack: 50, check: flagged });
    // 1.37 of something priced 1.00 each is not a pack of anything.
    expect(of(rows, "product", "p22").data).toMatchObject({ unitsPerPack: null, check: "No pack size." });
  });

  it("reads supplier contact details and shows what is missing", () => {
    const { rows } = fromMarketMan(sample());
    const bakery = of(rows, "supplier", "v9001");
    expect(bakery.data).toEqual({ name: "Example Bakery", email: "orders@bakery.example", phone: "5550100", orderMethod: "email", orderDays: [0, 2], cutoffTime: "17:00", minimumOrder: 150 });
    expect(supplierMissing(bakery.data)).toEqual([]);
    expect(of(rows, "supplier", "v9005").data.email).toBe("a@meats.example");
    expect(supplierMissing(of(rows, "supplier", "v9002").data)).toEqual(["order days"]);
    expect(supplierMissing(of(rows, "supplier", "v9004").data)).toEqual(["how orders are sent", "order days"]);
    expect(of(rows, "supplier", "v9003").include).toBe(false); // not used for orders
    // A supplier that only shows up on a price still gets a row, with everything to fill in.
    expect(supplierMissing(of(rows, "supplier", "v9006").data)).toEqual(["an email or phone for orders", "order days"]);
    expect(time24("09:30 PM")).toBe("21:30");
    expect(time24("12:15 AM")).toBe("00:15");
    expect(time24("soon")).toBeNull();
  });

  it("says what an item is missing", () => {
    const { rows } = fromMarketMan(sample());
    expect(itemMissing(of(rows, "item", "i3").data, 0)).toEqual(["kind not confirmed", "no par", "no storage area", "no supplier"]);
    expect(itemMissing({ ...of(rows, "item", "i1").data, groupGuessed: false }, 1)).toEqual([]);
  });
});

describe("turning checked rows into import rows", () => {
  const ticked = () => {
    const { rows } = fromMarketMan(sample());
    const pick = <K extends StagedRow["kind"]>(kind: K) => rows.filter((r): r is Extract<StagedRow, { kind: K }> => r.kind === kind && r.include);
    return { suppliers: pick("supplier"), areas: pick("area"), items: pick("item"), products: pick("product") };
  };

  it("gives one line per supplier product, plus a line per extra storage area", () => {
    const { rows, productsLeftOut } = toImportRows(ticked(), { openingStock: false });
    const buns = rows.filter((r) => r.item === "Burger Buns");
    expect(buns).toHaveLength(2);
    expect(buns[0]).toMatchObject({ supplier: "Example Bakery", code: "BN-12", unitsPerPack: 96, price: 48, area: "Walk-in", onHand: null, unit: "each", costGroup: "food" });
    expect(buns[1]).toMatchObject({ supplier: null, area: "Dry store" });
    // Chuck's two products have no pack size: the item still comes in, without them.
    expect(rows.filter((r) => r.item === "Chuck")).toMatchObject([{ supplier: null, area: "Walk-in" }]);
    expect(productsLeftOut).toBe(2);
    expect(rows.some((r) => r.item === "Label Printer")).toBe(false);
    expect(rows.map((r) => r.line)).toEqual(rows.map((_, n) => n + 1));
  });

  it("carries the stock on the shelf only when asked", () => {
    const { rows } = toImportRows(ticked(), { openingStock: true });
    expect(rows.find((r) => r.item === "Burger Buns")).toMatchObject({ area: "Walk-in", onHand: 40 });
  });

  it("drops products of a supplier that is not ticked", () => {
    const t = ticked();
    t.suppliers = t.suppliers.filter((s) => s.ref !== "v9001");
    const { rows } = toImportRows(t, { openingStock: false });
    expect(rows.filter((r) => r.item === "Burger Buns").every((r) => r.supplier === null)).toBe(true);
  });
});

describe("a spreadsheet through the wizard", () => {
  it("groups rows into items, suppliers, areas and products", () => {
    const line = { costGroup: "food" as const, category: "Bakery", unit: "each", par: 96, min: null, pricedBy: "pack" as const };
    const { rows } = fromSpreadsheet([
      { ...line, line: 2, item: "Buns", supplier: "Example Bakery", code: "BN-1", description: "Bun", pack: "8 x 12", unitsPerPack: 96, price: 38.5, area: "Dry store", onHand: 10 },
      { ...line, line: 3, item: "Buns", supplier: "Second Bakery", code: null, description: "Bun", pack: null, unitsPerPack: null, price: null },
    ]);
    expect(rows.filter((r) => r.kind === "item")).toHaveLength(1);
    expect(rows.filter((r) => r.kind === "supplier")).toHaveLength(2);
    expect(rows.filter((r) => r.kind === "product").map((p) => (p.kind === "product" ? p.data.check : ""))).toEqual([null, "No pack size."]);
    const item = rows.find((r) => r.kind === "item");
    expect(item?.kind === "item" && item.data).toMatchObject({ groupGuessed: false, onHand: 10, areas: ["a:dry store"] });
  });
});
