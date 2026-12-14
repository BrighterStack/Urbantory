import { describe, expect, it } from "vitest";
import { costPercent, costPerBaseUnit, belowTarget, costRecipes, margin, suggestedPrice, yieldLoss, type ItemCost } from "./cost";

const each = [{ unit: "each", factor: 1 }, { unit: "case", factor: 48 }];
const lb = [{ unit: "lb", factor: 1 }];
const oz = [{ unit: "oz", factor: 1 }, { unit: "lb", factor: 16 }];

const items: ItemCost[] = [
  { itemId: "bun", name: "Bun", reviewed: true, units: each, costPerBase: 0.5 },
  { itemId: "beef", name: "Beef", reviewed: true, units: oz, costPerBase: 0.25 },
  { itemId: "mayo", name: "Mayo", reviewed: true, units: oz, costPerBase: 0.1 },
  { itemId: "new", name: "New Pickle", reviewed: false, units: each, costPerBase: 0.2 },
  { itemId: "free", name: "Unpriced Salt", reviewed: true, units: oz, costPerBase: null },
];

describe("cost per base unit", () => {
  it("per pack: price divided by what the pack holds", () => {
    expect(costPerBaseUnit({ pricedBy: "pack", lastPrice: 24, unitsPerPack: 48 }, each)).toBe(0.5);
  });
  it("per lb: straight for items counted in lb, converted for items counted in oz", () => {
    expect(costPerBaseUnit({ pricedBy: "weight", lastPrice: 2.19, unitsPerPack: 40 }, lb)).toBe(2.19);
    expect(costPerBaseUnit({ pricedBy: "weight", lastPrice: 4, unitsPerPack: 640 }, oz)).toBe(0.25);
  });
  it("is unknown without a price, or when a per-lb item has no lb unit", () => {
    expect(costPerBaseUnit({ pricedBy: "pack", lastPrice: null, unitsPerPack: 48 }, each)).toBeNull();
    expect(costPerBaseUnit({ pricedBy: "weight", lastPrice: 2, unitsPerPack: 1 }, each)).toBeNull();
  });
});

describe("plate cost", () => {
  it("adds up the lines in any of the item's units", () => {
    const costs = costRecipes(
      [{ id: "burger", name: "Burger", yieldQty: 1, lines: [
        { itemId: "bun", subRecipeId: null, qty: 1, unit: "Each" },
        { itemId: "beef", subRecipeId: null, qty: 0.25, unit: "lb" },
      ] }],
      items,
    );
    expect(costs.get("burger")).toEqual({ batchCost: 1.5, cost: 1.5, complete: true, missing: [] });
  });

  it("a prep item shows what is lost between what goes in and what comes out", () => {
    // 1 lb of tomatoes gives 13 oz of slices.
    expect(yieldLoss({ yieldQty: 13, yieldUnit: "oz", lines: [{ qty: 1, unit: "LB" }] })).toEqual({ inQty: 16, outQty: 13, unit: "oz", lossPct: 18.8 });
    // Not comparable: a sauce measured in portions, or a weight against a volume.
    expect(yieldLoss({ yieldQty: 10, yieldUnit: "portion", lines: [{ qty: 1, unit: "lb" }] })).toBeNull();
    expect(yieldLoss({ yieldQty: 10, yieldUnit: "oz", lines: [{ qty: 1, unit: "qt" }] })).toBeNull();
    expect(yieldLoss({ yieldQty: 10, yieldUnit: "oz", lines: [{ qty: 2, unit: "each" }] })).toBeNull();
  });

  it("a sub-recipe is costed per unit of its yield", () => {
    const costs = costRecipes(
      [
        { id: "sauce", name: "House Sauce", yieldQty: 32, lines: [{ itemId: "mayo", subRecipeId: null, qty: 2, unit: "lb" }] },
        { id: "burger", name: "Burger", yieldQty: 1, lines: [
          { itemId: "bun", subRecipeId: null, qty: 1, unit: "each" },
          { itemId: null, subRecipeId: "sauce", qty: 1.5, unit: "oz" },
        ] },
      ],
      items,
    );
    expect(costs.get("sauce")).toMatchObject({ batchCost: 3.2, cost: 0.1 });
    expect(costs.get("burger")?.cost).toBe(0.65);
  });

  it("an unchecked or unpriced item makes the cost incomplete and says why", () => {
    const costs = costRecipes(
      [{ id: "r", name: "R", yieldQty: 1, lines: [
        { itemId: "bun", subRecipeId: null, qty: 1, unit: "each" },
        { itemId: "new", subRecipeId: null, qty: 2, unit: "each" },
        { itemId: "free", subRecipeId: null, qty: 1, unit: "oz" },
        { itemId: "beef", subRecipeId: null, qty: 1, unit: "cup" },
      ] }],
      items,
    );
    const r = costs.get("r")!;
    expect(r.complete).toBe(false);
    expect(r.cost).toBe(0.5);
    expect(r.missing).toEqual(["New Pickle has not been checked yet", "Unpriced Salt has no price yet", 'Beef is not counted in "cup"']);
  });

  it("a recipe that contains itself does not loop forever", () => {
    const costs = costRecipes(
      [
        { id: "a", name: "A", yieldQty: 1, lines: [{ itemId: null, subRecipeId: "b", qty: 1, unit: "each" }] },
        { id: "b", name: "B", yieldQty: 1, lines: [{ itemId: null, subRecipeId: "a", qty: 1, unit: "each" }] },
      ],
      items,
    );
    expect(costs.get("a")?.complete).toBe(false);
  });

  it("food cost percent", () => {
    expect(costPercent(1.5, 6)).toBe(25);
    expect(costPercent(1.5, null)).toBeNull();
    expect(costPercent(1.5, 0)).toBeNull();
  });
});

describe("margin on a dish", () => {
  it("is the menu price less the plate cost", () => {
    expect(margin(1.5, 6)).toEqual({ amount: 4.5, pct: 75 });
    expect(margin(7, 6)).toEqual({ amount: -1, pct: -16.7 });
    expect(margin(1.5, null)).toBeNull();
    expect(margin(1.5, 0)).toBeNull();
  });
});

describe("target margins", () => {
  it("suggests the price that meets the target", () => {
    expect(suggestedPrice(3, { type: "pct", value: 70 })).toBe(10);
    expect(suggestedPrice(3, { type: "amount", value: 6.5 })).toBe(9.5);
    expect(suggestedPrice(2.5, { type: "pct", value: 72 })).toBe(8.93);
    expect(suggestedPrice(0, { type: "pct", value: 70 })).toBeNull();
  });
  it("flags a dish only when it keeps less than the target", () => {
    expect(belowTarget(3, 10, { type: "pct", value: 70 })).toBe(false);
    expect(belowTarget(3.2, 10, { type: "pct", value: 70 })).toBe(true);
    expect(belowTarget(3, 10, { type: "amount", value: 7 })).toBe(false);
    expect(belowTarget(3.5, 10, { type: "amount", value: 7 })).toBe(true);
    expect(belowTarget(3, null, { type: "pct", value: 70 })).toBe(false);
  });
});

describe("waste on an ingredient", () => {
  it("costs the amount plus its waste", () => {
    const items: ItemCost[] = [{ itemId: "cuke", name: "Cucumber", reviewed: true, units: [{ unit: "lb", factor: 1 }], costPerBase: 2 }];
    const recipes = [
      { id: "plain", name: "Plain", yieldQty: 1, lines: [{ itemId: "cuke", subRecipeId: null, qty: 0.8, unit: "lb" }] },
      { id: "waste", name: "With waste", yieldQty: 1, lines: [{ itemId: "cuke", subRecipeId: null, qty: 0.8, unit: "lb", wastePct: 2 }] },
    ];
    const costs = costRecipes(recipes, items);
    expect(costs.get("plain")!.cost).toBe(1.6);
    expect(costs.get("waste")!.cost).toBe(1.632);
  });
});
