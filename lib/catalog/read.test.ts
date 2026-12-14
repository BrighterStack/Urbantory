import { describe, expect, it } from "vitest";
import { looksLike, readableType } from "../upload";
import { parseCatalogImport } from "./import";
import { catalogReadToCsv } from "./read";

describe("a photographed price list", () => {
  it("becomes spreadsheet rows that pass through the normal import checks", () => {
    const csv = catalogReadToCsv({
      is_list: true,
      rows: [
        { item: "Brioche Buns", cost_group: "food", category: "Bakery", count_unit: "each", par: null, min: null, supplier: "Example Bakery, Inc.", supplier_code: "BN-0412", supplier_description: 'Brioche bun 4" sliced', pack_size: "48 EA", units_per_pack: 48, price: 23.5, priced_by: "pack" },
        { item: "Mystery Sauce", cost_group: "food", category: null, count_unit: null, par: null, min: null, supplier: null, supplier_code: null, supplier_description: null, pack_size: null, units_per_pack: null, price: null, priced_by: null },
      ],
    });
    const parsed = parseCatalogImport(csv);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({ item: "Brioche Buns", supplier: "Example Bakery, Inc.", description: 'Brioche bun 4" sliced', unitsPerPack: 48, price: 23.5, unit: "each" });
    // The row with no count unit is held back for a person, not guessed.
    expect(parsed.problems).toHaveLength(1);
    expect(parsed.problems[0].line).toBe(3);
  });

  it("cannot smuggle a spreadsheet formula in", () => {
    const csv = catalogReadToCsv({
      is_list: true,
      rows: [{ item: "=HYPERLINK(1)", cost_group: "food", category: null, count_unit: "each", par: null, min: null, supplier: null, supplier_code: null, supplier_description: null, pack_size: null, units_per_pack: null, price: null, priced_by: null }],
    });
    expect(csv.split("\n")[1].startsWith("'=")).toBe(true);
  });
});

describe("upload type check", () => {
  it("goes by the first bytes, not the name or the type the phone claims", () => {
    const pdf = Buffer.from("%PDF-1.7 rest");
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(readableType("application/pdf", pdf)).toBe("application/pdf");
    expect(readableType("image/jpeg", jpg)).toBe("image/jpeg");
    // Phones often send no type, or a wrong one, for a file that is fine.
    expect(readableType("", pdf)).toBe("application/pdf");
    expect(readableType("application/octet-stream", jpg)).toBe("image/jpeg");
    expect(readableType("image/jpeg", pdf)).toBe("application/pdf");
    expect(readableType("image/jpeg", Buffer.from("<html>not a picture"))).toBeNull();
    expect(readableType("image/heic", Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]))).toBeNull();
    expect(looksLike(Buffer.from("<html>"), "image/png")).toBe(false);
  });
});
