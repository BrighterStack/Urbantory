import Link from "next/link";
import { Empty, SiteShell, buttonClass, cardClass, money, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { listRecipes } from "@/lib/recipes/data";
import { loadSite } from "@/lib/site";

export default sitePage(async function RecipesPage({ params, searchParams }: PageProps<"/sites/[locationId]/recipes">) {
  const { locationId } = await params;
  const { site, data: recipes } = await loadSite(locationId, (q) => listRecipes(q, locationId));
  const base = `/sites/${site.locationId}/recipes`;
  const dishes = recipes.filter((r) => !r.isSubRecipe);
  const subs = recipes.filter((r) => r.isSubRecipe);

  const list = (rows: typeof recipes) => (
    <ul className="rows">
      {rows.map((r) => (
        <li key={r.id}>
          <Link href={`${base}/${r.id}`} className={`${cardClass} flex items-center justify-between gap-3 hover:bg-black/5 dark:hover:bg-white/10 ${r.active ? "" : "opacity-50"}`}>
            <span className="flex flex-col">
              <span className="font-medium">{r.name}</span>
              <span className="text-sm opacity-70">
                {r.lines.length} ingredient{r.lines.length === 1 ? "" : "s"}
                {r.isSubRecipe ? ` · makes ${r.yieldQty} ${r.yieldUnit ?? ""}` : r.menuPrice != null ? ` · sells for ${money(r.menuPrice)}` : " · no menu price"}
                {r.cost.complete ? "" : " · cost incomplete"}
              </span>
            </span>
            <span className="text-right text-sm">
              <span className="block font-semibold">
                {money(r.cost.cost)}
                {r.isSubRecipe ? ` / ${r.yieldUnit ?? "unit"}` : ""}
              </span>
              {r.margin != null ? (
                <span className="block opacity-70">
                  {money(r.margin)} margin · {r.marginPct}%
                </span>
              ) : null}
            </span>
          </Link>
        </li>
      ))}
    </ul>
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
      {dishes.length > 0 ? <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Dishes</h2> : null}
      {list(dishes)}
      {subs.length > 0 ? <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Made in-house (sauces, prep)</h2> : null}
      {list(subs)}
    </SiteShell>
  );
});
