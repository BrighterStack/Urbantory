import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { listItemCosts, listRecipes } from "@/lib/recipes/data";
import { loadSite } from "@/lib/site";
import { listToastMenu } from "@/lib/toast";
import { addRecipeLineAction, linkToastAction, removeRecipeLineAction, saveRecipeAction } from "../actions";

export default sitePage(async function RecipePage({ params, searchParams }: PageProps<"/sites/[locationId]/recipes/[recipeId]">) {
  const { locationId, recipeId } = await params;
  const isNew = recipeId === "new";
  const { site, data } = await loadSite(locationId, async (q) => ({
    recipes: await listRecipes(q, locationId),
    items: await listItemCosts(q, locationId),
    toast: await listToastMenu(q, locationId),
  }));
  const r = isNew ? null : data.recipes.find((x) => x.id === recipeId);
  if (!isNew && !r) notFound();
  const canEdit = can(site, "manager", "admin");
  const soldAs = r ? data.toast.find((t) => t.recipeId === r.id) ?? null : null;
  // What this recipe could be tied to: anything on the menu that no other recipe has taken.
  const toastChoices = data.toast.filter((t) => t.active && (!t.recipeId || t.recipeId === r?.id));
  const base = `/sites/${site.locationId}/recipes`;
  const subs = data.recipes.filter((x) => x.isSubRecipe && x.active && x.id !== r?.id);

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
          {r.costPct != null ? (
            <p className="text-sm">
              {r.costPct}% of the {money(r.menuPrice)} menu price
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
          {r.lines.length === 0 ? <Empty>No ingredients yet.</Empty> : null}
          <ul className={r.lines.length ? `${cardClass} flex flex-col divide-y divide-black/10 dark:divide-white/15` : ""}>
            {r.lines.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                <span>
                  <span className="font-medium">{l.name}</span>
                  <span className="text-sm opacity-70">
                    {" "}
                    · {qty(l.qty)} {l.unit}
                    {l.subRecipeId ? " (made in-house)" : ""}
                  </span>
                </span>
                {canEdit ? (
                  <form action={removeRecipeLineAction}>
                    <input type="hidden" name="locationId" value={site.locationId} />
                    <input type="hidden" name="recipeId" value={r.id} />
                    <input type="hidden" name="lineId" value={l.id} />
                    <button type="submit" className="text-sm text-red-700 underline dark:text-red-400">
                      Remove
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
          {canEdit ? (
            <form action={addRecipeLineAction} className={`${cardClass} flex flex-col gap-3`}>
              <input type="hidden" name="locationId" value={site.locationId} />
              <input type="hidden" name="recipeId" value={r.id} />
              <Field label="Add an ingredient">
                <select name="source" required defaultValue="" className={inputClass}>
                  <option value="" disabled>
                    Choose…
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
              </Field>
              <div className="flex gap-2">
                <Field label="How much">
                  <input name="qty" type="number" inputMode="decimal" min="0" step="any" required className={inputClass} />
                </Field>
                <Field label="Unit" hint="One of the item's units. Not needed for in-house recipes.">
                  <input name="unit" maxLength={20} placeholder="oz" className={inputClass} />
                </Field>
              </div>
              <button type="submit" className={secondaryButtonClass}>
                Add ingredient
              </button>
            </form>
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
            Made in-house and used in other recipes (a sauce, a prep)
          </label>
          <div className="flex gap-2">
            <Field label="Makes how many" hint="1 for a single dish.">
              <input name="yieldQty" type="number" inputMode="decimal" min="0" step="any" defaultValue={r?.yieldQty ?? 1} className={inputClass} />
            </Field>
            <Field label="Measured in" hint="For in-house recipes: oz, portion…">
              <input name="yieldUnit" maxLength={20} defaultValue={r?.yieldUnit ?? ""} className={inputClass} />
            </Field>
          </div>
          <Field label="Menu price ($)" hint="For dishes. Used to show the food cost %.">
            <input name="menuPrice" type="number" inputMode="decimal" min="0" step="0.01" defaultValue={r?.menuPrice ?? ""} className={inputClass} />
          </Field>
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
