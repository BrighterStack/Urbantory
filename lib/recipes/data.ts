import { UserError, isUuid } from "@/lib/data";
import type { Queryable } from "@/lib/db";
import { belowTarget, costPercent, costPerBaseUnit, costRecipes, margin, suggestedPrice, type MarginTarget, type ItemCost, type RecipeCost, type RecipeForCost } from "./cost";

// Recipes, plate cost, margins and spend. Runs as the signed-in person (security rules apply).

async function rows<T>(q: Queryable, text: string, params: unknown[] = []): Promise<T[]> {
  return (await q.query(text, params)).rows as T[];
}

/**
 * Every item with the latest price paid for it, per base unit. With daysAgo, the price as it
 * stood that many days ago instead (a product with no price that old uses its earliest one).
 */
export async function listItemCosts(q: Queryable, locationId: string, daysAgo: number | null = null): Promise<ItemCost[]> {
  const items = await rows<{
    itemId: string;
    name: string;
    reviewed: boolean;
    units: { unit: string; factor: number }[];
    suppliers: { pricedBy: "pack" | "weight"; lastPrice: number | null; unitsPerPack: number }[];
  }>(
    q,
    `select it.id as "itemId", it.name, it.reviewed,
            coalesce((select json_agg(json_build_object('unit', u.unit, 'factor', u.to_base_factor::float8) order by u.position)
                      from item_unit u where u.item_id = it.id), '[]'::json) as units,
            -- most recently priced supplier first
            coalesce((select json_agg(json_build_object('pricedBy', si.priced_by::text, 'lastPrice', (case when $2::int is null then si.last_price else coalesce(
                                                          (select ph.price from price_history ph where ph.supplier_item_id = si.id and ph.effective_date <= current_date - $2::int
                                                           order by ph.effective_date desc, ph.created_at desc limit 1),
                                                          (select ph.price from price_history ph where ph.supplier_item_id = si.id order by ph.effective_date, ph.created_at limit 1),
                                                          si.last_price) end)::float8,
                                                        'unitsPerPack', si.units_per_pack::float8)
                                      order by (select max(ph.created_at) from price_history ph where ph.supplier_item_id = si.id) desc nulls last)
                      from supplier_item si where si.item_id = it.id and si.active and si.last_price is not null), '[]'::json) as suppliers
     from item it where it.location_id = $1 and it.active order by it.name`,
    [locationId, daysAgo],
  );
  return items.map((i) => ({
    itemId: i.itemId,
    name: i.name,
    reviewed: i.reviewed,
    units: i.units,
    costPerBase: i.suppliers.map((s) => costPerBaseUnit(s, i.units)).find((c) => c != null) ?? null,
  }));
}

export type RecipeRow = {
  id: string;
  name: string;
  isSubRecipe: boolean;
  yieldQty: number;
  yieldUnit: string | null;
  menuPrice: number | null;
  active: boolean;
  cost: RecipeCost;
  costPct: number | null;
  /** The dish's own target margin, when it has one (otherwise the site's default applies). */
  targetType: "pct" | "amount" | null;
  targetValue: number | null;
  /** Menu price minus plate cost, and that as a share of the price. Null without a menu price. */
  margin: number | null;
  marginPct: number | null;
};

type RecipeBase = Omit<RecipeRow, "cost" | "costPct" | "margin" | "marginPct"> & { lines: RecipeLine[] };
export type RecipeLine = { id: string; itemId: string | null; subRecipeId: string | null; name: string; qty: number; unit: string; wastePct: number };

async function loadRecipes(q: Queryable, locationId: string): Promise<RecipeBase[]> {
  return rows<RecipeBase>(
    q,
    `select r.id, r.name, r.is_sub_recipe as "isSubRecipe", r.yield_qty::float8 as "yieldQty", r.yield_unit as "yieldUnit",
            r.menu_price::float8 as "menuPrice", r.active,
            r.target_margin_type as "targetType", r.target_margin_value::float8 as "targetValue",
            coalesce((select json_agg(json_build_object('id', l.id, 'itemId', l.item_id, 'subRecipeId', l.sub_recipe_id,
                                                        'name', coalesce(it.name, sr.name), 'qty', l.qty::float8, 'unit', l.unit, 'wastePct', l.waste_pct::float8)
                                      order by l.created_at, l.id)
                      from recipe_line l left join item it on it.id = l.item_id left join recipe sr on sr.id = l.sub_recipe_id
                      where l.recipe_id = r.id), '[]'::json) as lines
     from recipe r where r.location_id = $1 order by r.is_sub_recipe, r.name`,
    [locationId],
  );
}

export async function listRecipes(q: Queryable, locationId: string): Promise<(RecipeRow & { lines: RecipeLine[] })[]> {
  const [recipes, items] = [await loadRecipes(q, locationId), await listItemCosts(q, locationId)];
  const costs = costRecipes(recipes as RecipeForCost[], items);
  return recipes.map((r) => {
    const cost = costs.get(r.id) ?? { batchCost: 0, cost: 0, complete: false, missing: [] };
    const m = r.isSubRecipe ? null : margin(cost.cost, r.menuPrice);
    return { ...r, cost, costPct: costPercent(cost.cost, r.menuPrice), margin: m?.amount ?? null, marginPct: m?.pct ?? null };
  });
}

export type MarginDish = {
  id: string;
  name: string;
  menuPrice: number;
  cost: number;
  margin: number;
  marginPct: number;
  complete: boolean;
  /** The target that applies: the dish's own, else the site's default, else none. */
  target: (MarginTarget & { own: boolean }) | null;
  /** The price that would meet the target at today's cost. */
  suggestedPrice: number | null;
  below: boolean;
  /** Plate cost at the prices of CREEP_DAYS ago (only when asked for). */
  costBefore: number | null;
};
export type Margins = {
  /** Active dishes with a menu price: below target first, then thinnest margin first. */
  dishes: MarginDish[];
  /** Plain average across dishes whose cost is complete. Null when there are none. */
  averagePct: number | null;
  /** Active dishes left out because they have no menu price. */
  noPrice: { id: string; name: string }[];
  siteTargetPct: number | null;
};

export const CREEP_DAYS = 30;

/** Margin per dish from the latest prices paid, against its target. Needs no sales figures. */
export async function getMargins(q: Queryable, locationId: string, opts: { creep?: boolean } = {}): Promise<Margins> {
  const siteTargetPct = (await rows<{ t: number | null }>(q, `select target_margin_pct::float8 as t from location where id = $1`, [locationId]))[0]?.t ?? null;
  const all = await listRecipes(q, locationId);
  const active = all.filter((r) => !r.isSubRecipe && r.active);
  const before = opts.creep ? costRecipes(all as RecipeForCost[], await listItemCosts(q, locationId, CREEP_DAYS)) : null;
  const dishes = active
    .filter((r) => r.menuPrice != null && r.margin != null && r.marginPct != null)
    .map((r): MarginDish => {
      const target: MarginDish["target"] =
        r.targetType && r.targetValue != null ? { type: r.targetType, value: r.targetValue, own: true } : siteTargetPct != null ? { type: "pct", value: siteTargetPct, own: false } : null;
      return {
        id: r.id,
        name: r.name,
        menuPrice: r.menuPrice as number,
        cost: r.cost.cost,
        margin: r.margin as number,
        marginPct: r.marginPct as number,
        complete: r.cost.complete,
        target,
        suggestedPrice: target ? suggestedPrice(r.cost.cost, target) : null,
        below: target != null && r.cost.complete && belowTarget(r.cost.cost, r.menuPrice, target),
        costBefore: before?.get(r.id)?.cost ?? null,
      };
    })
    .sort((x, y) => Number(y.below) - Number(x.below) || x.marginPct - y.marginPct);
  const sure = dishes.filter((d) => d.complete);
  return {
    dishes,
    averagePct: sure.length ? Math.round((sure.reduce((n, d) => n + d.marginPct, 0) / sure.length) * 10) / 10 : null,
    noPrice: active.filter((r) => r.menuPrice == null).map((r) => ({ id: r.id, name: r.name })),
    siteTargetPct,
  };
}

/**
 * Opens an alert for each dish below its target margin and closes the ones that are back on
 * target. Does nothing (and costs nothing) at a site where no target is set.
 */
export async function syncMarginAlerts(q: Queryable, locationId: string): Promise<void> {
  const any = await rows(
    q,
    `select 1 from location l where l.id = $1 and (l.target_margin_pct is not null
       or exists (select 1 from recipe r where r.location_id = l.id and r.target_margin_type is not null)
       or exists (select 1 from alert a where a.location_id = l.id and a.type = 'margin_below_target' and a.resolved_at is null))`,
    [locationId],
  );
  if (!any.length) return;
  const below = (await getMargins(q, locationId)).dishes
    .filter((d) => d.below && d.target)
    .map((d) => ({
      recipe_id: d.id,
      recipe_name: d.name,
      menu_price: d.menuPrice,
      cost: Math.round(d.cost * 100) / 100,
      margin: d.margin,
      margin_pct: d.marginPct,
      target_type: d.target!.type,
      target: d.target!.value,
      suggested_price: d.suggestedPrice,
    }));
  await q.query(`select app.sync_margin_alerts($1, $2::jsonb)`, [locationId, JSON.stringify(below)]);
}

export type RecipeInput = {
  id?: string | null;
  name: string;
  isSubRecipe: boolean;
  yieldQty: number | null;
  yieldUnit: string;
  menuPrice: number | null;
  active: boolean;
  /** The dish's own target margin. Left out or empty means the site's default. */
  targetType?: "pct" | "amount" | null;
  targetValue?: number | null;
};

export async function saveRecipe(q: Queryable, locationId: string, input: RecipeInput): Promise<string | null> {
  const name = input.name.trim();
  if (!name) throw new UserError("Give the recipe a name.");
  const yieldQty = input.yieldQty ?? 1;
  if (!(yieldQty > 0)) throw new UserError("Yield must be more than 0.");
  if (input.isSubRecipe && !input.yieldUnit.trim()) throw new UserError("Say what the yield is measured in (for example oz).");
  const hasTarget = !input.isSubRecipe && input.targetValue != null && (input.targetType === "pct" || input.targetType === "amount");
  if (hasTarget && !((input.targetValue as number) > 0)) throw new UserError("A target margin must be more than 0.");
  if (hasTarget && input.targetType === "pct" && (input.targetValue as number) >= 100) throw new UserError("A target margin % must be under 100.");
  const values = [locationId, name, input.isSubRecipe, yieldQty, input.yieldUnit.trim() || null, input.isSubRecipe ? null : input.menuPrice, input.active, hasTarget ? input.targetType : null, hasTarget ? input.targetValue : null];
  try {
    const res = input.id
      ? await rows<{ id: string }>(
          q,
          `update recipe set name = $2, is_sub_recipe = $3, yield_qty = $4, yield_unit = $5, menu_price = $6, active = $7,
                  target_margin_type = $8, target_margin_value = $9
           where location_id = $1 and id = $10 returning id`,
          [...values, input.id],
        )
      : await rows<{ id: string }>(
          q,
          `insert into recipe (location_id, name, is_sub_recipe, yield_qty, yield_unit, menu_price, active, target_margin_type, target_margin_value)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
          values,
        );
    return res[0]?.id ?? null;
  } catch (err) {
    if (err instanceof Error && err.message.includes("recipe_location_id_name_key")) throw new UserError("There is already a recipe with that name.");
    throw err;
  }
}

/** Adds an ingredient: "item:<id>" or "recipe:<id>" (a sub-recipe). */
export async function addRecipeLine(
  q: Queryable,
  locationId: string,
  recipeId: string,
  input: { source: string; qty: number | null; unit: string; wastePct?: number | null },
): Promise<boolean> {
  const waste = input.wastePct ?? 0;
  if (!(waste >= 0 && waste < 100)) throw new UserError("Waste must be between 0 and 99%.");
  const [kind, id] = input.source.split(":");
  if (!isUuid(id) || !isUuid(recipeId) || (kind !== "item" && kind !== "recipe")) throw new UserError("Choose an ingredient.");
  if (!(input.qty != null && input.qty > 0)) throw new UserError("Enter how much goes in.");
  if (kind === "recipe" && id === recipeId) throw new UserError("A recipe cannot contain itself.");
  let unit = input.unit.trim();
  if (kind === "item") {
    const units = await rows<{ unit: string }>(q, `select unit from item_unit where item_id = $1 and location_id = $2 order by position`, [id, locationId]);
    const match = units.find((u) => u.unit.toLowerCase() === unit.toLowerCase());
    if (!match) throw new UserError(`Use one of this item's units: ${units.map((u) => u.unit).join(", ") || "none set"}.`);
    unit = match.unit;
  } else {
    const sub = (await rows<{ unit: string | null }>(q, `select yield_unit as unit from recipe where id = $1 and location_id = $2 and is_sub_recipe`, [id, locationId]))[0];
    if (!sub) throw new UserError("Choose a sub-recipe.");
    unit = sub.unit ?? "portion";
  }
  const res = await rows(
    q,
    `insert into recipe_line (location_id, recipe_id, item_id, sub_recipe_id, qty, unit, waste_pct) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [locationId, recipeId, kind === "item" ? id : null, kind === "recipe" ? id : null, input.qty, unit, waste],
  );
  return res.length > 0;
}

/** Change how much of an ingredient goes in and its waste %. */
export async function updateRecipeLine(q: Queryable, locationId: string, recipeId: string, lineId: string, input: { qty: number | null; wastePct: number | null }): Promise<boolean> {
  if (!isUuid(lineId)) return false;
  if (!(input.qty != null && input.qty > 0)) throw new UserError("Enter how much goes in.");
  const waste = input.wastePct ?? 0;
  if (!(waste >= 0 && waste < 100)) throw new UserError("Waste must be between 0 and 99%.");
  const res = await rows(q, `update recipe_line set qty = $4, waste_pct = $5 where location_id = $1 and recipe_id = $2 and id = $3 returning id`, [locationId, recipeId, lineId, input.qty, waste]);
  return res.length > 0;
}

export async function removeRecipeLine(q: Queryable, locationId: string, recipeId: string, lineId: string): Promise<boolean> {
  if (!isUuid(lineId)) return false;
  const res = await rows(q, `delete from recipe_line where location_id = $1 and recipe_id = $2 and id = $3 returning id`, [locationId, recipeId, lineId]);
  return res.length > 0;
}

// ---------------------------------------------------------------------------
// Food cost %
// ---------------------------------------------------------------------------

export async function saveSalesDay(q: Queryable, locationId: string, date: string, netSales: number | null): Promise<boolean> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new UserError("Choose the day.");
  if (!(netSales != null && netSales >= 0)) throw new UserError("Enter the day's net sales.");
  const res = await rows(
    q,
    `insert into sales_day (location_id, business_date, net_sales) values ($1, $2::date, $3)
     on conflict (location_id, business_date) do update set net_sales = excluded.net_sales, imported_at = now() returning id`,
    [locationId, date, netSales],
  );
  return res.length > 0;
}

export type FoodCostDay = { date: string; label: string; sales: number | null; foodCost: number; other: number; pct: number | null };
export type FoodCost = {
  days: FoodCostDay[];
  sales: number;
  foodCost: number;
  /** Food + beverage purchases as a share of sales, over days that have sales entered. */
  pct: number | null;
  /** How many of the days have sales entered. The % is only reliable when all of them do. */
  salesDays: number;
  /** Price changes on posted invoices, biggest dollar effect first. effect = what the change added (or saved) on that line. */
  movers: { name: string; supplierName: string; changePct: number; spend: number; effect: number }[];
  /** What all the price changes together added to (or took off) the period's spend. */
  priceEffect: number;
  /** Food and drink spend by category, this period against the one before it, biggest change first. */
  categories: { name: string; spend: number; before: number; change: number }[];
  /** Food and drink spend in the period before this one, for comparison. */
  foodCostBefore: number;
  topSpend: { name: string; costGroup: string; spend: number }[];
};

/**
 * Food cost % from purchases: posted invoice lines for food and beverage items (packaging and
 * supplies are left out) divided by net sales. This is the purchases view; it becomes true
 * usage once counts and recipes feed it.
 */
export async function getFoodCost(q: Queryable, locationId: string, days = 14): Promise<FoodCost> {
  const span = Math.min(Math.max(Math.trunc(days), 1), 92);
  const daily = await rows<{ date: string; label: string; sales: number | null; foodCost: number; other: number }>(
    q,
    `with d as (select generate_series(current_date - ($2::int - 1), current_date, interval '1 day')::date as day),
     spend as (
       select coalesce(i.invoice_date, i.posted_at::date) as day,
              sum(il.line_total - coalesce(il.credit_amount, 0)) filter (where it.cost_group in ('food', 'beverage')) as food,
              sum(il.line_total - coalesce(il.credit_amount, 0)) filter (where it.cost_group not in ('food', 'beverage')) as other
       from invoice i join invoice_line il on il.invoice_id = i.id and il.line_type = 'item'
       join supplier_item si on si.id = il.supplier_item_id join item it on it.id = si.item_id
       where i.location_id = $1 and i.status = 'posted' group by 1)
     select to_char(d.day, 'YYYY-MM-DD') as date, to_char(d.day, 'Dy Mon DD') as label, s.net_sales::float8 as sales,
            coalesce(sp.food, 0)::float8 as "foodCost", coalesce(sp.other, 0)::float8 as other
     from d left join sales_day s on s.location_id = $1 and s.business_date = d.day left join spend sp on sp.day = d.day
     order by d.day desc`,
    [locationId, span],
  );
  const withSales = daily.filter((d) => d.sales != null && d.sales > 0);
  const sales = withSales.reduce((sum, d) => sum + (d.sales ?? 0), 0);
  // Deliveries do not line up with single days, so the headline uses the whole period.
  const foodCost = daily.reduce((sum, d) => sum + d.foodCost, 0);

  const movers = await rows<FoodCost["movers"][number]>(
    q,
    `select it.name, s.name as "supplierName", il.price_change_pct::float8 as "changePct", il.line_total::float8 as spend,
            round(il.line_total - il.line_total / (1 + il.price_change_pct / 100.0), 2)::float8 as effect
     from invoice i join invoice_line il on il.invoice_id = i.id
     join supplier_item si on si.id = il.supplier_item_id join item it on it.id = si.item_id join supplier s on s.id = i.supplier_id
     where i.location_id = $1 and i.status = 'posted' and il.price_change_pct is not null and il.price_change_pct <> 0
       and il.price_change_pct > -100
       and coalesce(i.invoice_date, i.posted_at::date) >= current_date - ($2::int - 1)
     order by abs(il.line_total - il.line_total / (1 + il.price_change_pct / 100.0)) desc limit 8`,
    [locationId, span],
  );
  const priceEffect = (
    await rows<{ total: number }>(
      q,
      `select coalesce(sum(il.line_total - il.line_total / (1 + il.price_change_pct / 100.0)), 0)::float8 as total
       from invoice i join invoice_line il on il.invoice_id = i.id and il.line_type = 'item'
       join supplier_item si on si.id = il.supplier_item_id join item it on it.id = si.item_id
       where i.location_id = $1 and i.status = 'posted' and il.price_change_pct is not null and il.price_change_pct > -100
         and it.cost_group in ('food', 'beverage')
         and coalesce(i.invoice_date, i.posted_at::date) >= current_date - ($2::int - 1)`,
      [locationId, span],
    )
  )[0].total;
  // The same number of days just before this period, so a category that jumped stands out.
  const categories = await rows<FoodCost["categories"][number]>(
    q,
    `select coalesce(nullif(trim(it.category), ''), 'No category') as name,
            coalesce(sum(il.line_total - coalesce(il.credit_amount, 0)) filter (where d.day >= current_date - ($2::int - 1)), 0)::float8 as spend,
            coalesce(sum(il.line_total - coalesce(il.credit_amount, 0)) filter (where d.day < current_date - ($2::int - 1)), 0)::float8 as before
     from invoice i join invoice_line il on il.invoice_id = i.id and il.line_type = 'item'
     join supplier_item si on si.id = il.supplier_item_id join item it on it.id = si.item_id
     cross join lateral (select coalesce(i.invoice_date, i.posted_at::date) as day) d
     where i.location_id = $1 and i.status = 'posted' and it.cost_group in ('food', 'beverage')
       and d.day >= current_date - (2 * $2::int - 1) and d.day <= current_date
     group by 1`,
    [locationId, span],
  ).then((list) =>
    list
      .map((c) => ({ ...c, change: Math.round((c.spend - c.before) * 100) / 100 }))
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
      .slice(0, 8),
  );
  const foodCostBefore = (
    await rows<{ total: number }>(
      q,
      `select coalesce(sum(il.line_total - coalesce(il.credit_amount, 0)), 0)::float8 as total
       from invoice i join invoice_line il on il.invoice_id = i.id and il.line_type = 'item'
       join supplier_item si on si.id = il.supplier_item_id join item it on it.id = si.item_id
       where i.location_id = $1 and i.status = 'posted' and it.cost_group in ('food', 'beverage')
         and coalesce(i.invoice_date, i.posted_at::date) >= current_date - (2 * $2::int - 1)
         and coalesce(i.invoice_date, i.posted_at::date) < current_date - ($2::int - 1)`,
      [locationId, span],
    )
  )[0].total;
  const topSpend = await rows<FoodCost["topSpend"][number]>(
    q,
    `select it.name, it.cost_group::text as "costGroup", sum(il.line_total - coalesce(il.credit_amount, 0))::float8 as spend
     from invoice i join invoice_line il on il.invoice_id = i.id and il.line_type = 'item'
     join supplier_item si on si.id = il.supplier_item_id join item it on it.id = si.item_id
     where i.location_id = $1 and i.status = 'posted' and coalesce(i.invoice_date, i.posted_at::date) >= current_date - ($2::int - 1)
     group by it.id order by 3 desc limit 8`,
    [locationId, span],
  );

  return {
    days: daily.map((d) => ({ ...d, pct: costPercent(d.foodCost, d.sales) })),
    sales,
    foodCost,
    pct: costPercent(foodCost, sales),
    salesDays: withSales.length,
    movers,
    priceEffect: Math.round(priceEffect * 100) / 100,
    categories,
    foodCostBefore,
    topSpend,
  };
}

export type WeeklyFoodCost = {
  days: number;
  /** Stock value at the start, deliveries in between, and stock value now, all at today's prices. */
  opening: number;
  received: number;
  closing: number;
  /** opening + received - closing: what actually went out (sold, wasted or given away). */
  used: number;
  sales: number;
  salesDays: number;
  pct: number | null;
  /** Food and drink items that could be included, and those left out (not counted both at the start and since, or no price yet). */
  itemsIncluded: number;
  itemsLeftOut: number;
  /** Items whose count went up by more than was delivered: a miscount somewhere. They pull the number down. */
  itemsOver: string[];
};

// Stock on hand as it stood at a moment: each item's latest count in each of its areas up to then,
// plus deliveries between that count and the moment.
const STOCK_AT = `
  with area_line as (
    select distinct on (l.item_id, l.storage_area_id) l.item_id, l.qty_base, c.submitted_at
    from stock_count_line l
    join stock_count c on c.id = l.stock_count_id and c.status in ('submitted', 'locked')
    join item_storage s on s.item_id = l.item_id and s.storage_area_id = l.storage_area_id
    where c.location_id = $1 and c.submitted_at <= $2::timestamptz
    order by l.item_id, l.storage_area_id, c.submitted_at desc
  ),
  counted as (select item_id, sum(qty_base) as qty, max(submitted_at) as since from area_line group by item_id)
  select c.item_id as "itemId",
         (c.qty + coalesce((
            select sum(case when si.priced_by = 'weight' and rl.actual_weight_lb is not null then rl.actual_weight_lb
                            else rl.qty_received * si.units_per_pack end)
            from receipt_line rl
            join receipt r on r.id = rl.receipt_id and r.status = 'submitted'
            join supplier_item si on si.id = rl.supplier_item_id
            where si.item_id = c.item_id and rl.problem is distinct from 'refused'
              and r.received_at > c.since and r.received_at <= $2::timestamptz), 0))::float8 as qty
  from counted c`;

/**
 * Food cost % from stock, the way an accountant works it out: stock at the start of the period
 * + deliveries - stock now, over sales. Unlike the purchases view it is not thrown off by a big
 * delivery landing just before or after the period. Only food and drink items that were counted
 * at or before the start and have a price are included; the rest are reported as left out.
 */
export async function getWeeklyFoodCost(q: Queryable, locationId: string, days = 7): Promise<WeeklyFoodCost> {
  const span = Math.min(Math.max(Math.trunc(days), 1), 35);
  const clock = (await rows<{ start: string; now: string }>(q, `select (now() - make_interval(days => $1::int))::text as start, now()::text as now`, [span]))[0];
  const stockAt = async (at: string) => new Map((await rows<{ itemId: string; qty: number }>(q, STOCK_AT, [locationId, at])).map((r) => [r.itemId, r.qty]));
  const opening = await stockAt(clock.start);
  const closing = await stockAt(clock.now);
  const received = new Map(
    (
      await rows<{ itemId: string; qty: number }>(
        q,
        `select si.item_id as "itemId",
                sum(case when si.priced_by = 'weight' and rl.actual_weight_lb is not null then rl.actual_weight_lb
                         else rl.qty_received * si.units_per_pack end)::float8 as qty
         from receipt_line rl
         join receipt r on r.id = rl.receipt_id and r.status = 'submitted'
         join supplier_item si on si.id = rl.supplier_item_id
         where rl.location_id = $1 and rl.problem is distinct from 'refused'
           and r.received_at > $2::timestamptz and r.received_at <= $3::timestamptz
         group by si.item_id`,
        [locationId, clock.start, clock.now],
      )
    ).map((r) => [r.itemId, r.qty]),
  );
  const groups = new Map(
    (await rows<{ id: string; name: string }>(q, `select id, name from item where location_id = $1 and active and cost_group in ('food', 'beverage')`, [locationId])).map((i) => [i.id, i.name]),
  );
  const costs = new Map((await listItemCosts(q, locationId)).map((c) => [c.itemId, c.costPerBase]));

  const total = { opening: 0, received: 0, closing: 0 };
  let itemsIncluded = 0;
  const itemsOver: string[] = [];
  for (const [itemId, name] of groups) {
    const cost = costs.get(itemId);
    const open = opening.get(itemId);
    const close = closing.get(itemId);
    if (cost == null || open == null || close == null) continue;
    const got = received.get(itemId) ?? 0;
    itemsIncluded += 1;
    total.opening += open * cost;
    total.received += got * cost;
    total.closing += close * cost;
    if (close > open + got + 1e-6) itemsOver.push(name);
  }
  const sales = (
    await rows<{ sales: number; n: number }>(
      q,
      `select coalesce(sum(net_sales), 0)::float8 as sales, count(*) filter (where net_sales > 0)::int as n
       from sales_day where location_id = $1 and business_date > current_date - $2::int and business_date <= current_date`,
      [locationId, span],
    )
  )[0];
  const round = (n: number) => Math.round(n * 100) / 100;
  const used = round(total.opening + total.received - total.closing);
  return {
    days: span,
    opening: round(total.opening),
    received: round(total.received),
    closing: round(total.closing),
    used,
    sales: sales.sales,
    salesDays: sales.n,
    pct: itemsIncluded > 0 ? costPercent(used, sales.sales) : null,
    itemsIncluded,
    itemsLeftOut: groups.size - itemsIncluded,
    itemsOver: itemsOver.sort().slice(0, 12),
  };
}
