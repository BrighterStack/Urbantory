import Link from "next/link";
import { Empty, SiteShell, cardClass, money, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { CREEP_DAYS, getFoodCost, getMargins, getWeeklyFoodCost } from "@/lib/recipes/data";
import { loadSite } from "@/lib/site";

const DAYS = 14;

export default sitePage(async function FoodCostPage({ params, searchParams }: PageProps<"/sites/[locationId]/food-cost">) {
  const { locationId } = await params;
  const { site, data: fc } = await loadSite(locationId, async (q, s) => (can(s, "buyer", "manager", "admin") ? { ...(await getFoodCost(q, locationId, DAYS)), week: await getWeeklyFoodCost(q, locationId), margins: await getMargins(q, locationId, { creep: true }) } : null));
  const week = fc?.week;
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

          {week ? (
            <section className={`${cardClass} flex flex-col gap-1`}>
              <div className="flex items-baseline justify-between">
                <span className="text-sm opacity-70">Used in the last {week.days} days, from counts</span>
                <span className="text-3xl font-semibold">{week.itemsIncluded > 0 ? money(week.used) : "—"}</span>
              </div>
              {week.itemsIncluded === 0 ? (
                <p className="text-sm opacity-70">
                  Not enough counts yet. This needs food and drink items counted at least {week.days} days ago and again since.
                </p>
              ) : (
                <>
                  <p className="text-sm opacity-70">
                    {money(week.opening)} in stock at the start + {money(week.received)} delivered − {money(week.closing)} in stock now ={" "}
                    <span className="font-semibold">{money(week.used)} used</span>
                  </p>
                  {week.itemsLeftOut > 0 ? (
                    <p className="text-sm text-amber-700 dark:text-amber-400">
                      {week.itemsLeftOut} food and drink item{week.itemsLeftOut === 1 ? " is" : "s are"} left out (not counted at both ends, or no price yet), so
                      the real figure is higher.
                    </p>
                  ) : null}
                  {week.itemsOver.length > 0 ? (
                    <p className="text-sm text-amber-700 dark:text-amber-400">
                      Counted higher than is possible, worth a recount: {week.itemsOver.join(", ")}.
                    </p>
                  ) : null}
                </>
              )}
              <p className="text-xs opacity-60">
                What actually went out: sold, wasted or given away. Stock is valued at today&apos;s prices. Packaging and supplies are left out.
              </p>
            </section>
          ) : null}

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">What moved costs · last {DAYS} days</h2>
            {fc.movers.length === 0 && fc.topSpend.length === 0 ? <Empty>Nothing yet. This fills in as invoices are posted.</Empty> : null}
            {fc.foodCost > 0 || fc.foodCostBefore > 0 ? (
              <p className="text-sm">
                Food and drink spend is <span className="font-semibold">{money(fc.foodCost)}</span>
                {fc.foodCostBefore > 0 ? (
                  <>
                    , {fc.foodCost >= fc.foodCostBefore ? "up" : "down"} {money(Math.abs(fc.foodCost - fc.foodCostBefore))} on the {fc.days.length} days before
                  </>
                ) : null}
                .{" "}
                {Math.abs(fc.priceEffect) >= 0.01 ? (
                  <>
                    Price changes {fc.priceEffect > 0 ? "added" : "took off"} about{" "}
                    <span className={`font-semibold ${fc.priceEffect > 0 ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400"}`}>{money(Math.abs(fc.priceEffect))}</span>; the rest is
                    buying more or less.
                  </>
                ) : (
                  "No prices changed, so any difference is buying more or less."
                )}
              </p>
            ) : null}
            {fc.categories.some((c) => c.change !== 0) ? (
              <>
                <h3 className="text-sm font-semibold opacity-70">By category, against the {fc.days.length} days before</h3>
                <ul className="rows">
                  {fc.categories.map((c) => (
                    <li key={c.name} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span>
                        <span className="font-medium">{c.name}</span>
                        <span className="block text-sm opacity-70">
                          {money(c.spend)} now · {money(c.before)} before
                        </span>
                      </span>
                      <span className={`font-semibold ${c.change > 0 ? "text-red-600 dark:text-red-400" : c.change < 0 ? "text-green-700 dark:text-green-400" : ""}`}>
                        {c.change > 0 ? "+" : c.change < 0 ? "−" : ""}
                        {money(Math.abs(c.change))}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {fc.movers.length > 0 ? <h3 className="text-sm font-semibold opacity-70">Prices that changed</h3> : null}
            {fc.movers.length > 0 ? (
              <ul className={`${cardClass} flex flex-col divide-y divide-black/10 text-sm dark:divide-white/15`}>
                {fc.movers.map((m, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                    <span>
                      <span className="font-medium">{m.name}</span>
                      <span className="opacity-70"> · {m.supplierName}</span>
                    </span>
                    <span className={`font-semibold ${m.changePct > 0 ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400"}`}>
                      {m.changePct > 0 ? "+" : ""}
                      {m.changePct}% · {m.effect > 0 ? "+" : "−"}
                      {money(Math.abs(m.effect))}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {fc.topSpend.length > 0 ? (
              <>
                <h3 className="text-sm font-semibold opacity-70">Biggest spend</h3>
                <ul className={`${cardClass} flex flex-col divide-y divide-black/10 text-sm dark:divide-white/15`}>
                  {fc.topSpend.map((t, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <span>
                        <span className="font-medium">{t.name}</span>
                        <span className="capitalize opacity-70"> · {t.costGroup}</span>
                      </span>
                      <span className="font-semibold">{money(t.spend)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Bought day by day</h2>
            <ul className={`${cardClass} flex flex-col divide-y divide-black/10 text-sm dark:divide-white/15`}>
              {fc.days.map((d) => (
                <li key={d.date} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                  <span className="w-24">{d.label}</span>
                  <span className="flex-1 opacity-70">
                    {money(d.foodCost)} food and drink bought
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </SiteShell>
  );
});
