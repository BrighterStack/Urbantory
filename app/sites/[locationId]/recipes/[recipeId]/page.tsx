import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { yieldLoss } from "@/lib/recipes/cost";
import { getMargins, listItemCosts, listRecipes } from "@/lib/recipes/data";
import { loadSite } from "@/lib/site";
import { listToastMenu } from "@/lib/toast";
import { addRecipeLineAction, linkToastAction, removeRecipeLineAction, updateRecipeLineAction, saveRecipeAction } from "../actions";

export default sitePage(async function RecipePage({ params, searchParams }: PageProps<"/sites/[locationId]/recipes/[recipeId]">) {
  const { locationId, recipeId } = await params;
  const isNew = recipeId === "new";
  const { site, data } = await loadSite(locationId, async (q) => ({
    recipes: await listRecipes(q, locationId),
    margins: await getMargins(q, locationId),
    items: await listItemCosts(q, locationId),
    toast: await listToastMenu(q, locationId),
  }));
  const r = isNew ? null : data.recipes.find((x) => x.id === recipeId);
  const dish = r ? data.margins.dishes.find((d) => d.id === r.id) : null;
  // What one ingredient line adds to the batch, waste included. Null when it cannot be priced yet.
  const lineCost = (l: { itemId: string | null; subRecipeId: string | null; qty: number; unit: string; wastePct: number }): number | null => {
    const amount = l.qty * (1 + l.wastePct / 100);
    if (l.subRecipeId) {
      const sub = data.recipes.find((x) => x.id === l.subRecipeId);
      return sub ? amount * sub.cost.cost : null;
    }
    const item = data.items.find((i) => i.itemId === l.itemId);
    const unit = item?.units.find((u) => u.unit.trim().toLowerCase() === l.unit.trim().toLowerCase());
    return item?.costPerBase != null && unit ? amount * unit.factor * item.costPerBase : null;
  };
  if (!isNew && !r) notFound();
  const canEdit = can(site, "manager", "admin");
  const soldAs = r ? data.toast.find((t) => t.recipeId === r.id) ?? null : null;
  // What this recipe could be tied to: anything on the menu that no other recipe has taken.
  const toastChoices = data.toast.filter((t) => t.active && (!t.recipeId || t.recipeId === r?.id));
  const base = `/sites/${site.locationId}/recipes`;
  const subs = data.recipes.filter((x) => x.isSubRecipe && x.active && x.id !== r?.id);
  const loss = r?.isSubRecipe ? yieldLoss(r) : null;

  return (
    <SiteShell site={site} title={r?.name ?? "New recipe"} query={await searchParams} back={{ href: base, label: "Recipes" }}>
      {r ? (
        <section className={`${cardClass} flex flex-col gap-1`}>
          <div className="flex items-baseline justify-between">
            <span className="text-sm opacity-70">{r.isSubRecipe ? `Cost per ${r.yieldUnit ?? "unit"}` : "Plate cost"}</span>
            <span className="text-2xl font-semibold">{money(r.cost.cost)}</span>
          </div>
          {r.isSubRecipe || r.yieldQty !== 1 ? (
            <p className="text-sm opacity-70">
              Whole batch: {money(r.cost.batchCost)} for {qty(r.yieldQty)} {r.yieldUnit ?? "portions"}
            </p>
          ) : null}
          {loss ? (
            <p className="text-sm">
              {qty(loss.inQty)} {loss.unit} goes in, {qty(loss.outQty)} {loss.unit} comes out: <span className="font-semibold">{loss.lossPct}% lost</span> to trim. The cost per {loss.unit} already
              includes it.
            </p>
          ) : null}
          {r.margin != null ? (
            <p className="text-sm">
              Margin <span className="font-semibold">{money(r.margin)}</span> ({r.marginPct}%) on the {money(r.menuPrice)} menu price
            </p>
          ) : null}
          {dish?.target ? (
            <p className={`text-sm ${dish.below ? "font-semibold text-red-700 dark:text-red-300" : ""}`}>
              {dish.below ? "Below target. " : ""}Target {dish.target.type === "pct" ? `${dish.target.value}%` : money(dish.target.value)}
              {dish.target.own ? "" : " (site)"}
              {dish.suggestedPrice != null ? ` · price to meet it: ${money(dish.suggestedPrice)}` : ""}
            </p>
          ) : null}
          {!r.cost.complete ? (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              Not complete: {r.cost.missing.join("; ")}. The cost leaves these out.
            </p>
          ) : null}
        </section>
      ) : null}

      {r ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Ingredients</h2>
          {r.lines.length === 0 && !canEdit ? <Empty>No ingredients yet.</Empty> : null}
          {r.lines.length > 0 || canEdit ? (
            <div className="sheet-wrap">
              <table className="sheet min-w-[30rem]">
                <thead>
                  <tr>
                    <th>Ingredient</th>
                    <th className="num w-24">How much</th>
                    <th className="w-20">Unit</th>
                    <th className="num w-24">Waste %</th>
                    <th className="num w-24">Cost</th>
                    <th>Kind</th>
                    {canEdit ? <th className="w-36" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {r.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="text font-medium">{l.name}</td>
                      <td className="num">
                        {canEdit ? <input form={`line-${l.id}`} name="qty" type="number" inputMode="decimal" min="0" step="any" required defaultValue={l.qty} aria-label={`How much ${l.name}`} /> : <span className="text">{qty(l.qty)}</span>}
                      </td>
                      <td className="text">{l.unit}</td>
                      <td className="num">
                        {canEdit ? <input form={`line-${l.id}`} name="wastePct" type="number" inputMode="decimal" min="0" max="99" step="any" defaultValue={l.wastePct || ""} placeholder="0" aria-label={`Waste % for ${l.name}`} /> : <span className="text">{l.wastePct ? `${l.wastePct}%` : "—"}</span>}
                      </td>
                      <td className="text num">{lineCost(l) != null ? money(lineCost(l)) : "—"}</td>
                      <td className="text text-muted">{l.subRecipeId ? "Prep item" : "Item"}</td>
                      {canEdit ? (
                        <td className="text flex items-center gap-3">
                          <form id={`line-${l.id}`} action={updateRecipeLineAction}>
                            <input type="hidden" name="locationId" value={site.locationId} />
                            <input type="hidden" name="recipeId" value={r.id} />
                            <input type="hidden" name="lineId" value={l.id} />
                            <button type="submit" className="underline">
                              Save
                            </button>
                          </form>
                          <form action={removeRecipeLineAction}>
                            <input type="hidden" name="locationId" value={site.locationId} />
                            <input type="hidden" name="recipeId" value={r.id} />
                            <input type="hidden" name="lineId" value={l.id} />
                            <button type="submit" className="text-red-700 underline dark:text-red-400">
                              Remove
                            </button>
                          </form>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                  {canEdit ? (
                    <tr className="new">
                      <td>
                        <select form="line-new" name="source" required defaultValue="" aria-label="Add an ingredient">
                          <option value="" disabled>
                            Add an ingredient…
                          </option>
                          {subs.length > 0 ? (
                            <optgroup label="Made in-house">
                              {subs.map((s) => (
                                <option key={s.id} value={`recipe:${s.id}`}>
                                  {s.name} (per {s.yieldUnit ?? "unit"})
                                </option>
                              ))}
                            </optgroup>
                          ) : null}
                          <optgroup label="Items">
                            {data.items.map((i) => (
                              <option key={i.itemId} value={`item:${i.itemId}`}>
                                {i.name} ({i.units.map((u) => u.unit).join(", ")})
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </td>
                      <td className="num">
                        <input form="line-new" name="qty" type="number" inputMode="decimal" min="0" step="any" required aria-label="How much" />
                      </td>
                      <td>
                        <input form="line-new" name="unit" maxLength={20} placeholder="oz" aria-label="Unit" />
                      </td>
                      <td className="num">
                        <input form="line-new" name="wastePct" type="number" inputMode="decimal" min="0" max="99" step="any" placeholder="0" aria-label="Waste %" />
                      </td>
                      <td />
                      <td className="text text-xs text-muted">Unit: one of the item&apos;s units. Leave empty for in-house.</td>
                      <td className="text">
                        <form id="line-new" action={addRecipeLineAction}>
                          <input type="hidden" name="locationId" value={site.locationId} />
                          <input type="hidden" name="recipeId" value={r.id} />
                          <button type="submit" className={`${secondaryButtonClass} !py-1.5`}>
                            Add
                          </button>
                        </form>
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

      {r && !r.isSubRecipe && (data.toast.length > 0 || soldAs) ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Sold in Toast as</h2>
          <form action={linkToastAction} className={`${cardClass} flex flex-col gap-2`}>
            <input type="hidden" name="locationId" value={site.locationId} />
            <input type="hidden" name="recipeId" value={r.id} />
            <div className="flex items-end gap-2">
              <select name="toastMenuItemId" defaultValue={soldAs?.id ?? ""} disabled={!canEdit} aria-label="Sold in Toast as" className={inputClass}>
                <option value="">Not tied to Toast</option>
                {soldAs && !soldAs.active ? <option value={soldAs.id}>{soldAs.name} (off the menu)</option> : null}
                {toastChoices.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.kind === "modifier" ? "Modifier: " : ""}
                    {t.name}
                    {t.groupName ? ` · ${t.groupName}` : ""}
                    {t.price != null ? ` · ${money(t.price)}` : ""}
                  </option>
                ))}
              </select>
              {canEdit ? (
                <button type="submit" className={`${secondaryButtonClass} py-2.5`}>
                  Save
                </button>
              ) : null}
            </div>
            <p className="text-sm text-muted">
              {soldAs
                ? soldAs.price != null
                  ? `Toast price ${money(soldAs.price)}. The menu price below follows it whenever Toast changes.`
                  : "Toast has no single price for this (it is priced by size, by time, or at the till), so the menu price below is yours to set."
                : "Tie this dish to its Toast item or modifier and its menu price will follow Toast."}
            </p>
          </form>
        </section>
      ) : null}

      <form action={saveRecipeAction} className={`${cardClass} flex flex-col gap-3`}>
        <h2 className="font-semibold">{r ? "Details" : "New recipe"}</h2>
        <input type="hidden" name="locationId" value={site.locationId} />
        {r ? <input type="hidden" name="id" value={r.id} /> : null}
        <fieldset disabled={!canEdit} className="flex flex-col gap-3">
          <Field label="Name">
            <input name="name" required maxLength={120} defaultValue={r?.name} className={inputClass} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="isSubRecipe" defaultChecked={r?.isSubRecipe} className="size-5" />
            Prep item: made in-house and used in other recipes (tomato slices cut from tomatoes, a sauce). Leave unticked for a menu item.
          </label>
          <div className="flex gap-2">
            <Field label="Makes how many" hint="1 for a menu item. For a prep item, what you end up with: 13 if 1 lb of tomatoes gives 13 oz of slices.">
              <input name="yieldQty" type="number" inputMode="decimal" min="0" step="any" defaultValue={r?.yieldQty ?? 1} className={inputClass} />
            </Field>
            <Field label="Measured in" hint="For prep items: oz, portion…">
              <input name="yieldUnit" maxLength={20} defaultValue={r?.yieldUnit ?? ""} className={inputClass} />
            </Field>
          </div>
          <Field label="Menu price ($)" hint="For dishes. Used to show the margin.">
            <input name="menuPrice" type="number" inputMode="decimal" min="0" step="0.01" defaultValue={r?.menuPrice ?? ""} className={inputClass} />
          </Field>
          <div className="flex gap-2">
            <Field label="Target margin" hint="For dishes. Leave empty to use the site's target.">
              <input name="targetValue" type="number" inputMode="decimal" min="0" step="0.01" defaultValue={r?.targetValue ?? ""} className={inputClass} />
            </Field>
            <Field label="Measured as">
              <select name="targetType" defaultValue={r?.targetType ?? "pct"} className={inputClass}>
                <option value="pct">% of the menu price</option>
                <option value="amount">$ per dish</option>
              </select>
            </Field>
          </div>
          {r ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="active" defaultChecked={r.active} className="size-5" /> In use
            </label>
          ) : null}
          {canEdit ? (
            <button type="submit" className={buttonClass}>
              {r ? "Save" : "Add recipe"}
            </button>
          ) : null}
        </fieldset>
      </form>
    </SiteShell>
  );
});
