// Plate cost. Pure functions: what a dish costs to make, from the latest prices paid.

export type ItemCost = {
  itemId: string;
  name: string;
  reviewed: boolean;
  /** The item's count units; factor = how many base units one of this unit holds. */
  units: { unit: string; factor: number }[];
  /** Latest price paid per base unit, or null if it has never been priced. */
  costPerBase: number | null;
};

const norm = (u: string) => u.trim().toLowerCase();

/**
 * Cost of one base unit of an item from how a supplier sells it.
 * Per pack: price / base units in the pack. Per lb (catch weight): the lb price, turned into
 * the item's base unit (lb itself, or through the item's own "lb" unit).
 */
export function costPerBaseUnit(
  s: { pricedBy: "pack" | "weight"; lastPrice: number | null; unitsPerPack: number },
  units: { unit: string; factor: number }[],
): number | null {
  if (s.lastPrice == null) return null;
  if (s.pricedBy === "pack") return s.unitsPerPack > 0 ? s.lastPrice / s.unitsPerPack : null;
  const lb = units.find((u) => ["lb", "lbs", "pound"].includes(norm(u.unit)));
  return lb && lb.factor > 0 ? s.lastPrice / lb.factor : null;
}

export type RecipeForCost = {
  id: string;
  name: string;
  yieldQty: number;
  /** wastePct: extra lost to trim or spoilage, on top of qty. 2 means qty x 1.02 is bought for the plate. */
  lines: { itemId: string | null; subRecipeId: string | null; qty: number; unit: string; wastePct?: number }[];
};

export type RecipeCost = {
  /** Cost of the whole batch (all lines). */
  batchCost: number;
  /** Cost of one portion: batch / yield. */
  cost: number;
  /** False when something could not be priced; the cost then leaves that part out. */
  complete: boolean;
  missing: string[];
};

/** Costs every recipe, following sub-recipes (a sauce made in-house). A recipe that contains itself is reported, not looped. */
export function costRecipes(recipes: RecipeForCost[], items: ItemCost[]): Map<string, RecipeCost> {
  const byId = new Map(recipes.map((r) => [r.id, r]));
  const itemById = new Map(items.map((i) => [i.itemId, i]));
  const done = new Map<string, RecipeCost>();
  const inProgress = new Set<string>();

  function cost(id: string): RecipeCost {
    const cached = done.get(id);
    if (cached) return cached;
    const recipe = byId.get(id);
    if (!recipe) return { batchCost: 0, cost: 0, complete: false, missing: ["a recipe that no longer exists"] };
    if (inProgress.has(id)) return { batchCost: 0, cost: 0, complete: false, missing: [`${recipe.name} contains itself`] };
    inProgress.add(id);

    let total = 0;
    const missing: string[] = [];
    for (const line of recipe.lines) {
      const withWaste = line.qty * (1 + (line.wastePct ?? 0) / 100);
      if (line.itemId) {
        const item = itemById.get(line.itemId);
        const unit = item?.units.find((u) => norm(u.unit) === norm(line.unit));
        if (!item) missing.push("an item that no longer exists");
        else if (!item.reviewed) missing.push(`${item.name} has not been checked yet`);
        else if (item.costPerBase == null) missing.push(`${item.name} has no price yet`);
        else if (!unit) missing.push(`${item.name} is not counted in "${line.unit}"`);
        else total += withWaste * unit.factor * item.costPerBase;
      } else if (line.subRecipeId) {
        const sub = cost(line.subRecipeId);
        total += withWaste * sub.cost;
        for (const m of sub.missing) if (!missing.includes(m)) missing.push(m);
      }
    }
    inProgress.delete(id);
    const result: RecipeCost = {
      batchCost: round(total),
      cost: round(recipe.yieldQty > 0 ? total / recipe.yieldQty : total),
      complete: missing.length === 0,
      missing,
    };
    done.set(id, result);
    return result;
  }

  for (const r of recipes) cost(r.id);
  return done;
}

const round = (n: number) => Math.round(n * 10000) / 10000;

/** Food cost %: cost as a share of the price. Null when there is no price to compare with. */
export function costPercent(cost: number, price: number | null): number | null {
  return price != null && price > 0 ? Math.round((cost / price) * 1000) / 10 : null;
}

/**
 * Margin on a dish: what is left of the menu price after the plate cost, in money and as a
 * share of the price. Null when there is no price to compare with.
 */
export function margin(cost: number, price: number | null): { amount: number; pct: number } | null {
  if (price == null || !(price > 0)) return null;
  return { amount: Math.round((price - cost) * 100) / 100, pct: Math.round(((price - cost) / price) * 1000) / 10 };
}

/** What a dish should keep after its plate cost: a share of the menu price, or dollars per dish. */
export type MarginTarget = { type: "pct" | "amount"; value: number };

/** The price that would give exactly the target margin at this cost, to the cent. */
export function suggestedPrice(cost: number, target: MarginTarget): number | null {
  if (!(cost > 0) || !(target.value > 0)) return null;
  if (target.type === "amount") return Math.ceil((cost + target.value) * 100 - 1e-6) / 100;
  return target.value < 100 ? Math.ceil((cost / (1 - target.value / 100)) * 100 - 1e-6) / 100 : null;
}

/** True when the dish keeps less than its target at this price. */
export function belowTarget(cost: number, price: number | null, target: MarginTarget): boolean {
  const m = margin(cost, price);
  if (!m) return false;
  return target.type === "amount" ? m.amount < target.value - 0.005 : m.pct < target.value - 0.05;
}

// Weights in oz and volumes in fl oz, so "1 lb in, 13 oz out" can be compared.
const WEIGHT: Record<string, number> = { oz: 1, ounce: 1, ounces: 1, lb: 16, lbs: 16, pound: 16, pounds: 16, g: 0.035274, gram: 0.035274, grams: 0.035274, kg: 35.274 };
const VOLUME: Record<string, number> = { "fl oz": 1, floz: 1, tsp: 1 / 6, tbsp: 0.5, cup: 8, cups: 8, pt: 16, pint: 16, qt: 32, quart: 32, gal: 128, gallon: 128, ml: 0.033814, l: 33.814, liter: 33.814, litre: 33.814 };

/**
 * For a prep item (tomato slices cut from whole tomatoes): how much goes in, how much comes out,
 * and the share lost to trim. Only when everything is a weight, or everything is a volume, so the
 * two can be compared. Null otherwise (a sauce measured in portions, say).
 */
export function yieldLoss(recipe: { yieldQty: number; yieldUnit: string | null; lines: { qty: number; unit: string; wastePct?: number }[] }): { inQty: number; outQty: number; unit: string; lossPct: number } | null {
  const unit = recipe.yieldUnit?.trim();
  if (!unit || recipe.lines.length === 0 || !(recipe.yieldQty > 0)) return null;
  const table = norm(unit) in WEIGHT ? WEIGHT : norm(unit) in VOLUME ? VOLUME : null;
  if (!table) return null;
  let inQty = 0;
  for (const line of recipe.lines) {
    const factor = table[norm(line.unit)];
    if (!factor) return null;
    inQty += (line.qty * (1 + (line.wastePct ?? 0) / 100) * factor) / table[norm(unit)];
  }
  if (!(inQty > 0) || recipe.yieldQty > inQty + 1e-9) return null;
  return { inQty: round(inQty), outQty: recipe.yieldQty, unit, lossPct: Math.round(((inQty - recipe.yieldQty) / inQty) * 1000) / 10 };
}
