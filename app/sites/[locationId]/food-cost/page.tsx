import { Empty, Field, SiteShell, cardClass, inputClass, money, secondaryButtonClass, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { getFoodCost, getWeeklyFoodCost } from "@/lib/recipes/data";
import { loadSite } from "@/lib/site";
import { saveSalesDayAction } from "../recipes/actions";

const DAYS = 14;

export default sitePage(async function FoodCostPage({ params, searchParams }: PageProps<"/sites/[locationId]/food-cost">) {
  const { locationId } = await params;
  const { site, data: fc } = await loadSite(locationId, async (q, s) => (can(s, "buyer", "manager", "admin") ? { ...(await getFoodCost(q, locationId, DAYS)), week: await getWeeklyFoodCost(q, locationId) } : null));
  const week = fc?.week;

  return (
    <SiteShell site={site} title="Food cost" query={await searchParams}>
      {!fc ? (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can see food cost.</p>
      ) : (
        <>
          <section className={`${cardClass} flex flex-col gap-1`}>
            <div className="flex items-baseline justify-between">
              <span className="text-sm opacity-70">Last {DAYS} days</span>
              <span className="text-3xl font-semibold">{fc.pct != null ? `${fc.pct}%` : "—"}</span>
            </div>
            <p className="text-sm opacity-70">
              {money(fc.foodCost)} of food and drink bought · {money(fc.sales)} in sales
            </p>
            {fc.salesDays < DAYS ? (
              <p className="text-sm text-amber-700 dark:text-amber-400">
                Sales are entered for {fc.salesDays} of {DAYS} days, so this % is too high. Enter the missing days below.
              </p>
            ) : null}
            <p className="text-xs opacity-60">
              Based on posted invoices for food and drink items. Packaging and supplies are left out. This is what was bought, not yet what was used.
            </p>
          </section>

          {week ? (
            <section className={`${cardClass} flex flex-col gap-1`}>
              <div className="flex items-baseline justify-between">
                <span className="text-sm opacity-70">Last {week.days} days, from counts</span>
                <span className="text-3xl font-semibold">{week.pct != null ? `${week.pct}%` : "—"}</span>
              </div>
              {week.itemsIncluded === 0 ? (
                <p className="text-sm opacity-70">
                  Not enough counts yet. This needs food and drink items counted at least {week.days} days ago and again since.
                </p>
              ) : (
                <>
                  <p className="text-sm opacity-70">
                    {money(week.opening)} in stock at the start + {money(week.received)} delivered − {money(week.closing)} in stock now ={" "}
                    <span className="font-semibold">{money(week.used)} used</span> · {money(week.sales)} in sales
                  </p>
                  {week.salesDays < week.days ? (
                    <p className="text-sm text-amber-700 dark:text-amber-400">
                      Sales are entered for {week.salesDays} of {week.days} days, so this % is too high.
                    </p>
                  ) : null}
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

          {can(site, "manager", "admin") ? (
            <form action={saveSalesDayAction} className={`${cardClass} flex flex-col gap-3`}>
              <h2 className="font-semibold">Enter a day&apos;s sales</h2>
              <p className="text-sm opacity-70">Net sales from Toast, until the nightly import is connected.</p>
              <input type="hidden" name="locationId" value={site.locationId} />
              <div className="flex gap-2">
                <Field label="Day">
                  <input name="date" type="date" required defaultValue={fc.days.find((d) => d.sales == null)?.date ?? fc.days[0]?.date} className={inputClass} />
                </Field>
                <Field label="Net sales ($)">
                  <input name="netSales" type="number" inputMode="decimal" min="0" step="0.01" required className={inputClass} />
                </Field>
              </div>
              <button type="submit" className={secondaryButtonClass}>
                Save sales
              </button>
            </form>
          ) : null}

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">What moved it</h2>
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
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Day by day</h2>
            <ul className={`${cardClass} flex flex-col divide-y divide-black/10 text-sm dark:divide-white/15`}>
              {fc.days.map((d) => (
                <li key={d.date} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                  <span className="w-24">{d.label}</span>
                  <span className="flex-1 opacity-70">
                    {d.sales != null ? `${money(d.sales)} sales` : "no sales entered"} · {money(d.foodCost)} bought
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
