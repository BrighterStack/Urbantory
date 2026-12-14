import Link from "next/link";
import { Empty, SiteShell, buttonClass, money, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { listRecipes } from "@/lib/recipes/data";
import { loadSite } from "@/lib/site";

export default sitePage(async function RecipesPage({ params, searchParams }: PageProps<"/sites/[locationId]/recipes">) {
  const { locationId } = await params;
  const { site, data: recipes } = await loadSite(locationId, (q) => listRecipes(q, locationId));
  const base = `/sites/${site.locationId}/recipes`;
  const dishes = recipes.filter((r) => !r.isSubRecipe);
  const subs = recipes.filter((r) => r.isSubRecipe);

  const list = (rows: typeof recipes, sub = false) =>
    rows.length === 0 ? null : (
    <div className="sheet-wrap">
      <table className="sheet min-w-[34rem]">
        <thead>
          <tr>
            <th>Recipe</th>
            <th className="text-right!">Ingredients</th>
            <th className="text-right!">{sub ? "Makes" : "Menu price"}</th>
            <th className="text-right!">Cost</th>
            {sub ? null : <th className="text-right!">Margin</th>}
            {sub ? null : <th className="text-right!">%</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={`hover:bg-black/5 dark:hover:bg-white/10 ${r.active ? "" : "opacity-50"}`}>
              <td className="px-2! py-2!">
                <Link href={`${base}/${r.id}`} className="font-medium underline-offset-2 hover:underline">
                  {r.name}
                </Link>
                {r.cost.complete ? null : <span className="block text-xs text-amber-700 dark:text-amber-400">cost incomplete</span>}
              </td>
              <td className="px-2! text-right tabular-nums">{r.lines.length}</td>
              <td className="whitespace-nowrap px-2! text-right tabular-nums">{sub ? `${r.yieldQty} ${r.yieldUnit ?? ""}` : r.menuPrice != null ? money(r.menuPrice) : "—"}</td>
              <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">
                {money(r.cost.cost)}
                {sub ? ` / ${r.yieldUnit ?? "unit"}` : ""}
              </td>
              {sub ? null : <td className="whitespace-nowrap px-2! text-right tabular-nums">{r.margin != null ? money(r.margin) : "—"}</td>}
              {sub ? null : <td className="whitespace-nowrap px-2! text-right tabular-nums">{r.marginPct != null ? `${r.marginPct}%` : "—"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <SiteShell site={site} title="Recipes" query={await searchParams}>
      <p className="text-sm opacity-70">
        What each dish costs to make, from the latest prices paid. Costs update whenever an invoice is posted.{" "}
        <Link href={`${base}/toast`} className="font-medium underline">
          See the Toast menu and prices
        </Link>
      </p>
      {can(site, "manager", "admin") ? (
        <Link href={`${base}/new`} className={buttonClass}>
          Add a recipe
        </Link>
      ) : null}
      {recipes.length === 0 ? <Empty>No recipes yet.</Empty> : null}
      {dishes.length > 0 ? <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Menu items</h2> : null}
      {list(dishes)}
      {subs.length > 0 ? <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Prep items (made in-house: sliced tomato, sauces)</h2> : null}
      {list(subs, true)}
    </SiteShell>
  );
});
