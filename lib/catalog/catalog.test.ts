import { describe, expect, it } from "vitest";
import { packSizeWarnings, parsePackSize } from "./pack-size";
import { matchSupplierCode, normalizeSupplierCode } from "./supplier-code";

describe("normalizeSupplierCode", () => {
  it("drops punctuation, case and leading zeros", () => {
    expect(normalizeSupplierCode("JUI-SDL1232")).toBe("JUISDL1232");
    expect(normalizeSupplierCode("029431")).toBe("29431");
    expect(normalizeSupplierCode(" zcn 201 ")).toBe("ZCN201");
    expect(normalizeSupplierCode("ab.12/3")).toBe("AB123");
  });

  it("keeps a code that is only zeros, and returns null for nothing", () => {
    expect(normalizeSupplierCode("000")).toBe("0");
    expect(normalizeSupplierCode("")).toBeNull();
    expect(normalizeSupplierCode("--")).toBeNull();
    expect(normalizeSupplierCode(null)).toBeNull();
  });
});

describe("matchSupplierCode", () => {
  const catalog = ["ZCN201", "JUISDL1232", "29431"];

  it("matches the same code written differently", () => {
    expect(matchSupplierCode("JUI-SDL1232", catalog)).toEqual({ code: "JUISDL1232", via: "exact" });
    expect(matchSupplierCode("029431", catalog)).toEqual({ code: "29431", via: "exact" });
  });

  it("removes a known supplier prefix", () => {
    expect(matchSupplierCode("BAZCN201", catalog, ["BA"])).toEqual({ code: "ZCN201", via: "prefix" });
  });

  it("does not remove a prefix it was not told about", () => {
    expect(matchSupplierCode("BAZCN201", catalog)).toBeNull();
  });

  it("prefers an exact match over a prefix match", () => {
    expect(matchSupplierCode("BAGEL1", ["BAGEL1", "GEL1"], ["BA"])).toEqual({ code: "BAGEL1", via: "exact" });
  });

  it("sends an ambiguous prefix match to review instead of guessing", () => {
    expect(matchSupplierCode("BAB100", ["B100", "100"], ["BA", "BAB"])).toBeNull();
  });

  it("returns null for no code or no match", () => {
    expect(matchSupplierCode(null, catalog)).toBeNull();
    expect(matchSupplierCode("NOPE", catalog, ["BA"])).toBeNull();
  });
});

describe("pack sizes", () => {
  it("reads common formats", () => {
    expect(parsePackSize("6 x 5 LB")).toEqual({ counts: [6, 5], unit: "LB", total: 30 });
    expect(parsePackSize("12 EA")).toEqual({ counts: [12], unit: "EA", total: 12 });
    expect(parsePackSize("4×2.5lb")).toEqual({ counts: [4, 2.5], unit: "LB", total: 10 });
    expect(parsePackSize("24")).toEqual({ counts: [24], unit: null, total: 24 });
  });

  it("returns null for text it cannot read", () => {
    expect(parsePackSize("case of some")).toBeNull();
    expect(parsePackSize("0 x 12 EA")).toBeNull();
    expect(parsePackSize("")).toBeNull();
  });

  it("flags the dozen stored as 8.33 x 12 EA", () => {
    expect(packSizeWarnings("8.33 × 12 EA")).toHaveLength(1);
  });

  it("allows fractions of a weight, and flags missing or unreadable sizes", () => {
    expect(packSizeWarnings("4 x 2.5 LB")).toEqual([]);
    expect(packSizeWarnings("12 EA")).toEqual([]);
    expect(packSizeWarnings("")).toEqual(["No pack size"]);
    expect(packSizeWarnings("a bunch")).toHaveLength(1);
  });
});
