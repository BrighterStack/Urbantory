import { describe, expect, it } from "vitest";
import {
  comparablePrice,
  convertToBase,
  isDuplicate,
  mappingKey,
  matchLine,
  matchSupplierName,
  needsApproval,
  priceJump,
  threeWayMatch,
  totalsCheck,
  type MatchCandidate,
} from "./rules";

describe("totals check", () => {
  it("passes when lines + fees + tax equal the total", () => {
    expect(totalsCheck([100.1, 20.2, 5, 8.31], 133.61).ok).toBe(true);
  });
  it("allows a 2 cent rounding difference but not 3", () => {
    expect(totalsCheck([10, 10], 20.02).ok).toBe(true);
    expect(totalsCheck([10, 10], 19.98).ok).toBe(true);
    expect(totalsCheck([10, 10], 20.03).ok).toBe(false);
  });
  it("does not drift on many small amounts", () => {
    expect(totalsCheck(Array(30).fill(0.1), 3).ok).toBe(true);
  });
  it("counts discounts as negative lines", () => {
    expect(totalsCheck([50, -5], 45).ok).toBe(true);
  });
  it("fails when the invoice has no total", () => {
    expect(totalsCheck([10], null).ok).toBe(false);
  });
});

describe("duplicate check", () => {
  const base = { supplierId: "s1", invoiceNumber: "INV-00123", invoiceDate: "2026-12-01", total: 99.5 };
  it("same supplier and number, however it is written", () => {
    expect(isDuplicate(base, { ...base, invoiceNumber: "inv 00123", invoiceDate: "2026-12-02", total: 1 })).toBe(true);
  });
  it("same supplier, date and total with a different number", () => {
    expect(isDuplicate(base, { ...base, invoiceNumber: "X9" })).toBe(true);
  });
  it("not a duplicate across suppliers or with no supplier", () => {
    expect(isDuplicate(base, { ...base, supplierId: "s2" })).toBe(false);
    expect(isDuplicate({ ...base, supplierId: null }, { ...base, supplierId: null })).toBe(false);
  });
  it("same date but different total is not a duplicate", () => {
    expect(isDuplicate(base, { ...base, invoiceNumber: "X9", total: 99.51 })).toBe(false);
  });
});

describe("matching a line to a supplier item", () => {
  const items: MatchCandidate[] = [
    { id: "a", code: "ZCN201", description: "Test Cola 12oz", packDescription: "24 CT" },
    { id: "b", code: "JUISDL1232", description: "Test Juice", packDescription: "12 x 32 OZ" },
    { id: "c", code: null, description: "Romaine Hearts", packDescription: "12 CT" },
    { id: "d", code: null, description: "Romaine Hearts", packDescription: "24 CT" },
    { id: "e", code: "29431", description: "Test Fries", packDescription: null },
  ];
  const none = new Map<string, string>();

  it("matches on code through punctuation, leading zeros and known prefixes", () => {
    expect(matchLine({ code: "JUI-SDL1232", description: "whatever" }, items, [], none)).toEqual({ supplierItemId: "b", how: "code" });
    expect(matchLine({ code: "029431", description: null }, items, [], none)).toEqual({ supplierItemId: "e", how: "code" });
    expect(matchLine({ code: "BAZCN201", description: null }, items, ["BA"], none)).toEqual({ supplierItemId: "a", how: "code" });
  });
  it("does not strip a prefix the supplier is not known to use", () => {
    expect(matchLine({ code: "BAZCN201", description: null }, items, [], none)).toBeNull();
  });

  it("does not trust a code when the printed name is exactly a different product", () => {
    const two = [
      { id: "tub", code: "MAYMTC30", description: "Example mayo tub 30 lb", packDescription: null },
      { id: "bag", code: null, description: "Example mayo bag in box", packDescription: null },
    ];
    expect(matchLine({ code: "MAY-MTC30", description: "Example Mayo Tub 30 LB" }, two, [], none)).toEqual({ supplierItemId: "tub", how: "code" });
    expect(matchLine({ code: "MAY-MTC30", description: "Example mayo, shipped" }, two, [], none)).toEqual({ supplierItemId: "tub", how: "code" });
    expect(matchLine({ code: "MAY-MTC30", description: "EXAMPLE MAYO BAG IN BOX" }, two, [], none)).toBeNull();
    const kept = new Map([[mappingKey("MAY-MTC30", "EXAMPLE MAYO BAG IN BOX"), "bag"]]);
    expect(matchLine({ code: "MAY-MTC30", description: "EXAMPLE MAYO BAG IN BOX" }, two, [], kept)).toEqual({ supplierItemId: "bag", how: "saved" });
  });
  it("uses a mapping a person saved earlier", () => {
    const saved = new Map([[mappingKey(null, "ROMAINE HRTS 12"), "c"]]);
    expect(matchLine({ code: null, description: "Romaine hrts 12" }, items, [], saved)).toEqual({ supplierItemId: "c", how: "saved" });
  });
  it("falls back to exact name, using pack size to tell two apart", () => {
    expect(matchLine({ code: null, description: "test  fries" }, items, [], none)).toEqual({ supplierItemId: "e", how: "name" });
    expect(matchLine({ code: null, description: "Romaine Hearts", pack: "24 ct" }, items, [], none)).toEqual({ supplierItemId: "d", how: "name" });
  });
  it("sends an unclear line to review instead of guessing", () => {
    expect(matchLine({ code: null, description: "Romaine Hearts" }, items, [], none)).toBeNull();
    expect(matchLine({ code: "NOPE1", description: "Mystery" }, items, [], none)).toBeNull();
    expect(matchLine({ code: null, description: null }, items, [], none)).toBeNull();
  });
});

describe("unit conversion", () => {
  const buns = { unitsPerPack: 48, itemUnits: [{ unit: "each", factor: 1 }, { unit: "case", factor: 48 }] };
  const chicken = { unitsPerPack: 40, itemUnits: [{ unit: "lb", factor: 1 }] };

  it("cases and blank units mean packs", () => {
    expect(convertToBase(2, "CS", buns)).toBe(96);
    expect(convertToBase(2, null, buns)).toBe(96);
  });
  it("the item's own units use the item's factors", () => {
    expect(convertToBase(7, "EA", buns)).toBe(7);
    expect(convertToBase(38.6, "LBS", chicken)).toBe(38.6);
  });
  it("a dozen is 12 each (the 8.33 x 12 mistake cannot happen)", () => {
    expect(convertToBase(8, "DZ", buns)).toBe(96);
  });
  it("converts between lb and oz", () => {
    expect(convertToBase(2, "LB", { unitsPerPack: 1, itemUnits: [{ unit: "oz", factor: 1 }] })).toBe(32);
    expect(convertToBase(8, "oz", chicken)).toBe(0.5);
  });
  it("returns null for a unit it does not understand", () => {
    expect(convertToBase(3, "PALLET", buns)).toBeNull();
    expect(convertToBase(3, "DZ", chicken)).toBeNull();
    expect(convertToBase(null, "CS", buns)).toBeNull();
  });
});

describe("price check", () => {
  it("compares per pack whatever unit was billed", () => {
    // billed by the dozen: 8 dz at $3 = $24 for 96 each; a pack is 48 each -> $12 per pack
    expect(comparablePrice({ pricedBy: "pack", unit: "DZ", unitPrice: 3, lineTotal: 24, convertedQty: 96, unitsPerPack: 48 })).toBe(12);
  });
  it("catch-weight items compare per lb", () => {
    expect(comparablePrice({ pricedBy: "weight", unit: "LB", unitPrice: 2.19, lineTotal: 84.53, convertedQty: 38.6, unitsPerPack: 40 })).toBe(2.19);
    expect(comparablePrice({ pricedBy: "weight", unit: "CS", unitPrice: 80, lineTotal: 80, convertedQty: 40, unitsPerPack: 40 })).toBeNull();
  });
  it("flags a jump over the threshold, up or down", () => {
    expect(priceJump(11.5, 10, 10)).toEqual({ flagged: true, pct: 15 });
    expect(priceJump(8, 10, 10).flagged).toBe(true);
    expect(priceJump(10.9, 10, 10).flagged).toBe(false);
    expect(priceJump(10.9, 10, 5).flagged).toBe(true);
  });
  it("uses 10% when the site has not set a threshold, and never flags a first price", () => {
    expect(priceJump(11.2, 10, null).flagged).toBe(true);
    expect(priceJump(50, null, 10)).toEqual({ flagged: false, pct: null });
  });
});

describe("three-way match", () => {
  it("billed equals received", () => {
    expect(threeWayMatch({ billed: 5, received: 5 })).toEqual({ status: "ok", creditQty: 0 });
  });
  it("billed more than received asks for a credit for the difference", () => {
    expect(threeWayMatch({ billed: 5, received: 3 })).toEqual({ status: "billed_more_than_received", creditQty: 2 });
  });
  it("a refused line that is still billed is credited in full", () => {
    expect(threeWayMatch({ billed: 5, received: 5, refused: true })).toEqual({ status: "billed_not_received", creditQty: 5 });
    expect(threeWayMatch({ billed: 2, received: 0 })).toEqual({ status: "billed_not_received", creditQty: 2 });
  });
  it("billed less than received needs no credit", () => {
    expect(threeWayMatch({ billed: 3, received: 5 })).toEqual({ status: "billed_less_than_received", creditQty: 0 });
  });
  it("catch weight allows a small tolerance", () => {
    expect(threeWayMatch({ billed: 38.6, received: 38.55, tolerance: 0.1 }).status).toBe("ok");
    expect(threeWayMatch({ billed: 40, received: 38.6, tolerance: 0.1 }).creditQty).toBe(1.4);
  });
  it("nothing to compare when the delivery was never received in the app", () => {
    expect(threeWayMatch({ billed: 5, received: null }).status).toBe("no_receipt");
  });
});

describe("who needs to approve", () => {
  it("approve all: always", () => {
    expect(needsApproval("approve_all", null, 10, false)).toBe(true);
  });
  it("auto-post clean: only when something is flagged", () => {
    expect(needsApproval("auto_post_clean", null, 5000, false)).toBe(false);
    expect(needsApproval("auto_post_clean", null, 10, true)).toBe(true);
  });
  it("approve above an amount: over the amount, or flagged", () => {
    expect(needsApproval("approve_above_amount", 500, 500, false)).toBe(false);
    expect(needsApproval("approve_above_amount", 500, 500.01, false)).toBe(true);
    expect(needsApproval("approve_above_amount", 500, 20, true)).toBe(true);
  });
});

import { closestProducts } from "./rules";

describe("closest existing products for an unmatched line", () => {
  const catalog = [
    { id: "a", description: "Brioche bun 4in", itemName: "Brioche Buns" },
    { id: "b", description: "Sesame bun 4in", itemName: "Sesame Buns" },
    { id: "c", description: "Ketchup 12x20oz", itemName: "Ketchup" },
  ];
  it("puts the most alike first and leaves out the unrelated", () => {
    expect(closestProducts("BRIOCHE BUN 4IN SLICED", catalog).map((p) => p.id)).toEqual(["a", "b"]);
  });
  it("suggests nothing when nothing is alike, or there is no description", () => {
    expect(closestProducts("Nitrile gloves large", catalog)).toEqual([]);
    expect(closestProducts(null, catalog)).toEqual([]);
    expect(closestProducts("12 24 48", catalog)).toEqual([]);
  });
});

describe("which supplier sent the invoice", () => {
  const suppliers = [
    { id: "rl", name: "RL Example Goods Dist. INC" },
    { id: "kl", name: "EXAMPLELINE DISTRIBUTION" },
    { id: "kt", name: "Exampletilla" },
    { id: "cw", name: "EXAMPLE WARE" },
    { id: "bb", name: "Corner Poultry", invoiceNames: ["Bbexamplechickenllc"] },
  ];
  it("ignores spaces, punctuation and company words", () => {
    expect(matchSupplierName("R & L Example Goods Dist INC", suppliers)).toBe("rl");
    expect(matchSupplierName("Exampleline LLC", suppliers)).toBe("kl");
    expect(matchSupplierName("ExampleWare", suppliers)).toBe("cw");
  });
  it("uses a printed name a person matched before", () => {
    expect(matchSupplierName("BBEXAMPLECHICKENLLC", suppliers)).toBe("bb");
  });
  it("does not guess when unsure", () => {
    expect(matchSupplierName("Example", suppliers)).toBeNull();
    expect(matchSupplierName("Somebody Else Foods", suppliers)).toBeNull();
    expect(matchSupplierName(null, suppliers)).toBeNull();
  });
});

describe("units suppliers bill in", () => {
  const flour = { unitsPerPack: 50, itemUnits: [{ unit: "lb", factor: 1 }] };
  it("a bag is a pack, and a piece of something counted by weight is the pack", () => {
    expect(convertToBase(2, "BG", flour)).toBe(100);
    expect(convertToBase(1, "PC", { unitsPerPack: 6, itemUnits: [{ unit: "lb", factor: 1 }] })).toBe(6);
    expect(convertToBase(3, "EA", { unitsPerPack: 24, itemUnits: [{ unit: "each", factor: 1 }] })).toBe(3);
  });
});
