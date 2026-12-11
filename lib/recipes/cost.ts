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
