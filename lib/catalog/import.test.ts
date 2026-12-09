import { describe, expect, it } from "vitest";
import { parseCatalogImport, parseCsv } from "./import";

describe("reading a catalog spreadsheet", () => {
  it("reads quoted cells, other separators and a leading marker", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, ""y""",2\n\n')).toEqual([["a", "b"], ['x, "y"', "2"]]);
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("accepts different column names and reads a clean row", () => {
    const r = parseCatalogImport("Item Name,Type,UOM,Vendor,SKU,Pack Size,Cost\nBuns,Food,Each,Test Bakery,BN-1,8 x 12 EA,$38.50\n");
    expect(r.problems).toEqual([]);
    expect(r.rows[0]).toMatchObject({ line: 2, item: "Buns", costGroup: "food", unit: "each", supplier: "Test Bakery", code: "BN-1", description: "Buns", unitsPerPack: 96, price: 38.5, pricedBy: "pack" });
  });

  it("holds back a pack size that looks wrong instead of copying it", () => {
    const r = parseCatalogImport("Item,Cost group,Count unit,Supplier,Pack size\nEggs,food,each,Farm,8.33 x 12 EA\n");
    expect(r.rows).toEqual([]);
    expect(r.problems[0]).toMatchObject({ line: 2 });
    expect(r.problems[0].message).toContain("8.33 x 12 EA");
    const fixed = parseCatalogImport("Item,Cost group,Count unit,Supplier,Pack size,Units per pack\nEggs,food,each,Farm,8.33 x 12 EA,180\n");
    expect(fixed.rows[0].unitsPerPack).toBe(180);
    expect(fixed.warnings).toHaveLength(1);
  });

  it("explains bad rows and keeps the good ones", () => {
    const r = parseCatalogImport("Item,Cost group,Count unit,Price\nNapkins,paper,each,1\n,food,each,1\nCups,packaging,each,abc\nLids,packaging,each,\n");
    expect(r.rows.map((x) => x.item)).toEqual(["Lids"]);
    expect(r.problems.map((p) => p.line)).toEqual([2, 3, 4]);
    expect(r.rows[0].supplier).toBeNull();
  });

  it("refuses a file with no item, unit or cost group column", () => {
    expect(parseCatalogImport("Name of thing,Price\nX,1\n").problems).toHaveLength(3);
    expect(parseCatalogImport("").problems).toHaveLength(1);
  });
});
