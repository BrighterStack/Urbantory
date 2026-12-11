import Link from "next/link";
import { Empty, SiteShell, cardClass, money, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { CREEP_DAYS, getMargins } from "@/lib/recipes/data";
import { loadSite } from "@/lib/site";

export default sitePage(async function FoodCostPage({ params, searchParams }: PageProps<"/sites/[locationId]/food-cost">) {
  const { locationId } = await params;
  const { site, data: fc } = await loadSite(locationId, async (q, s) => (can(s, "buyer", "manager", "admin") ? { margins: await getMargins(q, locationId, { creep: true }) } : null));
  const m = fc?.margins;
  const recipes = `/sites/${site.locationId}/recipes`;
  const below = m?.dishes.filter((d) => d.below).length ?? 0;
  // Margin creep: how much the plate cost has moved on its own while the menu price stood still.
  const creep = (d: NonNullable<typeof m>["dishes"][number]) => {
    if (d.costBefore == null || Math.abs(d.cost - d.costBefore) < 0.005) return null;
    const points = Math.round(((d.cost - d.costBefore) / d.menuPrice) * 1000) / 10;
    return d.cost > d.costBefore
      ? `Cost up ${money(d.cost - d.costBefore)} in ${CREEP_DAYS} days (was ${money(d.costBefore)}): margin down ${points} points`
      : null;
  };

  return (
    <SiteShell site={site} title="Margins" query={await searchParams}>
      {!fc ? (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can see margins.</p>
      ) : (
        <>
          <section className={`${cardClass} flex flex-col gap-1`}>
            <div className="flex items-baseline justify-between">
              <span className="text-sm opacity-70">Average margin</span>
              <span className="text-3xl font-semibold">{m?.averagePct != null ? `${m.averagePct}%` : "—"}</span>
            </div>
            {m && below > 0 ? (
              <p className="text-sm font-semibold text-red-700 dark:text-red-300">
                {below} dish{below === 1 ? " is" : "es are"} below target.
              </p>
            ) : null}
            <p className="text-sm opacity-70">
              {m?.siteTargetPct != null ? `Site target: ${m.siteTargetPct}%.` : "No site target set (Manage → settings). A dish can have its own target on its recipe."}
            </p>
            <p className="text-xs opacity-60">
              Menu price less plate cost, as a share of the price, averaged across dishes with a full cost. Plate costs use the latest prices paid and update whenever an
              invoice is posted.
            </p>
          </section>

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Margin per dish · below target first, then thinnest</h2>
            {m && m.dishes.length === 0 ? <Empty>No dish has a recipe and a menu price yet.</Empty> : null}
            {m && m.dishes.length > 0 ? (
              <div className={`${cardClass} overflow-x-auto p-0`}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-black/10 text-left text-xs uppercase tracking-wide opacity-70 dark:border-white/15">
                      <th className="px-3 py-2 font-semibold">Dish</th>
                      <th className="px-3 py-2 text-right font-semibold">Price</th>
                      <th className="px-3 py-2 text-right font-semibold">Cost</th>
                      <th className="px-3 py-2 text-right font-semibold">Margin</th>
                      <th className="px-3 py-2 text-right font-semibold">%</th>
                      <th className="px-3 py-2 text-right font-semibold">Target</th>
                      <th className="px-3 py-2 text-right font-semibold">Price to meet it</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/10 dark:divide-white/15">
                    {m.dishes.map((d) => (
                      <tr key={d.id}>
                        <td className="px-3 py-2">
                          <Link href={`${recipes}/${d.id}`} className="font-medium underline-offset-2 hover:underline">
                            {d.name}
                          </Link>
                          {creep(d) ? <span className="block text-xs text-red-600 dark:text-red-400">{creep(d)}</span> : null}
                          {d.complete ? null : <span className="block text-xs text-amber-700 dark:text-amber-400">cost incomplete, so the margin shows too high</span>}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{money(d.menuPrice)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{money(d.cost)}</td>
                        <td className={`px-3 py-2 text-right font-semibold tabular-nums ${d.margin < 0 ? "text-red-600 dark:text-red-400" : ""}`}>{money(d.margin)}</td>
                        <td className={`px-3 py-2 text-right tabular-nums ${d.margin < 0 || d.below ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>{d.marginPct}%</td>
                        <td className="px-3 py-2 text-right tabular-nums opacity-70">{d.target ? (d.target.type === "pct" ? `${d.target.value}%` : money(d.target.value)) : "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{d.below && d.suggestedPrice != null ? money(d.suggestedPrice) : d.target ? "on target" : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {m && m.noPrice.length > 0 ? (
              <p className="text-sm text-amber-700 dark:text-amber-400">
                No menu price, so no margin: {m.noPrice.slice(0, 8).map((d) => d.name).join(", ")}
                {m.noPrice.length > 8 ? ` and ${m.noPrice.length - 8} more` : ""}.
              </p>
            ) : null}
          </section>
        </>
      )}
    </SiteShell>
  );
});
