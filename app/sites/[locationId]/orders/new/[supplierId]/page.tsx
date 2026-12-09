import { KeepTyped } from "@/components/keep-typed";
import { ListSearch } from "@/components/list-search";
import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, sitePage, smallInputClass } from "@/components/ui";
import { getOrderWarnings, packCost } from "@/lib/data";
import { getOrderPlan } from "@/lib/order-plan";
import { dayLabel } from "@/lib/ordering";
import { loadSite } from "@/lib/site";
import { createOrderAction } from "../../actions";

export default sitePage(async function NewOrderPage({
  params,
  searchParams,
}: PageProps<"/sites/[locationId]/orders/new/[supplierId]">) {
  const { locationId, supplierId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => {
    const plan = await getOrderPlan(q, locationId, supplierId);
    if (!plan) return null;
    return { ...plan, warnings: await getOrderWarnings(q, locationId, supplierId) };
  });
  if (!data) notFound();
  const { supplier, lines, warnings, schedule } = data;
  const byUsage = lines.some((l) => l.basis === "usage");
  const short = lines.filter((l) => l.runsShort).length;
  const perDay = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);
  const suggestedTotal = lines.reduce((sum, l) => sum + l.suggested * packCost(l), 0);
  const belowMinimum = supplier.minimumOrder != null && suggestedTotal < supplier.minimumOrder;

  return (
    <SiteShell
      site={site}
      title={`Order from ${supplier.name}`}
      query={await searchParams}
      back={{ href: `/sites/${site.locationId}/orders`, label: "Orders" }}
    >
      {warnings.pastCutoff ? (
        <p role="alert" className="rounded-lg bg-amber-500/15 p-3 text-sm">
          It is past today&apos;s cutoff ({supplier.cutoffTime}). This order may not make the next delivery.
        </p>
      ) : null}
      {warnings.notAnOrderDay ? (
        <p role="alert" className="rounded-lg bg-amber-500/15 p-3 text-sm">
          Today is not one of this supplier&apos;s order days.
        </p>
      ) : null}

      {lines.length === 0 ? (
        <Empty>This supplier has no products yet. Open an item and add this supplier under &quot;Where you buy it&quot;.</Empty>
      ) : (
        <form action={createOrderAction} className="flex flex-col gap-3">
        <KeepTyped id="order" />
          <input type="hidden" name="locationId" value={site.locationId} />
          <input type="hidden" name="supplierId" value={supplier.id} />
          <div className={`${cardClass} flex flex-col gap-1 text-sm`}>
            <p className="font-semibold">
              {schedule.orderInDays === 0 ? "Order today" : `Next order day is ${dayLabel(schedule.orderDate)}`} · arrives {dayLabel(schedule.deliveryDate)}
            </p>
            <p className="opacity-70">
              The delivery after that is {dayLabel(schedule.nextDeliveryDate)}, so this order has to last {schedule.coverDays} day{schedule.coverDays === 1 ? "" : "s"} from today.
            </p>
            {short ? (
              <p className="font-semibold text-red-600 dark:text-red-400">
                {short} item{short === 1 ? "" : "s"} will run out before this order arrives.
              </p>
            ) : null}
          </div>
          <p className="text-sm opacity-70">
            {byUsage
              ? "Amounts are filled in from what you use per day (the last four weeks of invoices), enough to last until the delivery after next plus the item's minimum. Items without enough history are filled back to par."
              : "Amounts are filled in to bring each item back up to par. Once there are two weeks of posted invoices they follow what you use per day."}{" "}
            Change any of them. Amounts are in packs.
          </p>
          <p className={`text-sm ${belowMinimum ? "rounded-lg bg-amber-500/15 p-3" : "opacity-70"}`}>
            Filled-in order comes to about {money(suggestedTotal)}.
            {supplier.minimumOrder != null ? ` This supplier's minimum is ${money(supplier.minimumOrder)}.` : ""}
            {belowMinimum ? " You are below it." : ""}
          </p>
          <ListSearch listId="order-lines" count={lines.length} placeholder="Search products" />
          <ul id="order-lines" className="flex flex-col gap-2">
            {lines.map((l) => {
              const below = l.counted && l.par != null && l.onHand + l.onOrder < l.par;
              return (
                <li key={l.supplierItemId} className={`${cardClass} flex items-center justify-between gap-3`}>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{l.itemName}</span>
                    <span className="text-sm opacity-70">
                      {l.description}
                      {l.packDescription ? ` · ${l.packDescription}` : ""} · {money(packCost(l))}/pack
                      {l.priceChangePct != null ? (
                        <span className={`ml-2 inline-block font-semibold ${l.priceChangePct > 0 ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400"}`}>
                          {l.priceChangePct > 0 ? "▲" : "▼"} {Math.abs(l.priceChangePct)}% vs last price
                        </span>
                      ) : null}
                    </span>
                    <span className={`text-sm ${below ? "font-semibold text-red-600 dark:text-red-400" : "opacity-70"}`}>
                      {l.counted ? `${qty(l.onHand)} ${l.baseUnit ?? ""} on hand` : "Not counted yet, so no amount is suggested"}
                      {l.par != null ? ` · par ${qty(l.par)}` : " · no par"}
                      {l.onOrder > 0 ? ` · ${qty(l.onOrder)} on order` : ""}
                    </span>
                    {l.usualSupplier ? (
                      <span className="text-xs font-medium opacity-80">Usually bought from {l.usualSupplier}, so nothing is suggested here</span>
                    ) : null}
                    {l.usagePerDay != null && !l.uncounted ? (
                      <span className={`text-sm ${l.runsShort ? "font-semibold text-red-600 dark:text-red-400" : "opacity-70"}`}>
                        Uses about {perDay(l.usagePerDay)} {l.baseUnit ?? ""} a day ({l.usageFrom === "counts" ? "from counts" : "from what was bought"}) · {l.daysLeft} day{l.daysLeft === 1 ? "" : "s"} left
                        {l.runsShort ? " · runs out before this arrives" : ""}
                        {l.toPar && !l.usualSupplier ? " · slow mover, filled to par" : ""}
                      </span>
                    ) : null}
                    {l.lastOrder ? (
                      <span className="text-xs opacity-70">
                        Last ordered {qty(l.lastOrder.qty)} pack{l.lastOrder.qty === 1 ? "" : "s"} on {l.lastOrder.date}
                      </span>
                    ) : null}
                    {l.cheaper ? (
                      <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                        Cheaper from {l.cheaper.supplierName}: {money(l.cheaper.perUnit)} vs {money(l.cheaper.ownPerUnit)} per {l.baseUnit ?? "unit"}
                      </span>
                    ) : null}
                  </span>
                  <label className="w-20 shrink-0 text-xs font-medium">
                    Packs
                    <input
                      name={`qty|${l.supplierItemId}`}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      defaultValue={l.suggested || ""}
                      className={`${smallInputClass} text-lg`}
                    />
                  </label>
                </li>
              );
            })}
          </ul>
          <Field label="Delivery date">
            <input name="expectedDate" type="date" defaultValue={schedule.deliveryDate} className={inputClass} />
          </Field>
          <Field label="Note to the supplier (optional)">
            <textarea name="notes" maxLength={500} rows={2} className={inputClass} />
          </Field>
          <button type="submit" className={`${buttonClass} sticky bottom-20 lg:bottom-4`}>
            Create order
          </button>
        </form>
      )}
    </SiteShell>
  );
});
