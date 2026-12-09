import Link from "next/link";
import { KeepTyped } from "@/components/keep-typed";
import { ListSearch } from "@/components/list-search";
import { Empty, SiteShell, buttonClass, cardClass, money, qty, sitePage, smallInputClass } from "@/components/ui";
import { can } from "@/lib/db";
import { getOrderSheetAll } from "@/lib/order-plan";
import { dayLabel } from "@/lib/ordering";
import { loadSite } from "@/lib/site";
import { createOrdersAction } from "../actions";

/** A new order starts from what the kitchen needs. The app splits it into one order per supplier. */
export default sitePage(async function NewOrderPage({ params, searchParams }: PageProps<"/sites/[locationId]/orders/new">) {
  const { locationId } = await params;
  const { site, data: sheet } = await loadSite(locationId, async (q, s) => (can(s, "buyer", "manager", "admin") ? getOrderSheetAll(q, locationId) : null));
  const base = `/sites/${site.locationId}/orders`;
  const needed = sheet?.lines.filter((l) => l.suggested > 0).length ?? 0;
  const perDay = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);

  return (
    <SiteShell site={site} title="New order" query={await searchParams} back={{ href: base, label: "Orders" }}>
      {!sheet ? (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can place orders.</p>
      ) : sheet.lines.length === 0 ? (
        <Empty>No products to order yet. Add suppliers and say where each item is bought.</Empty>
      ) : (
        <form action={createOrdersAction} className="flex flex-col gap-3">
          <KeepTyped id="order-all" />
          <input type="hidden" name="locationId" value={site.locationId} />
          <p className="text-sm opacity-70">
            {needed > 0
              ? `${needed} item${needed === 1 ? " needs" : "s need"} ordering and ${needed === 1 ? "is" : "are"} filled in at the top.`
              : "Nothing is below its level right now."}{" "}
            Change any amount, or search for anything else you want. Amounts are in packs. One order is made for each supplier.
          </p>

          {sheet.suppliers.some((s) => s.needed > 0) ? (
            <ul className={`${cardClass} flex flex-col divide-y divide-black/10 text-sm dark:divide-white/15`}>
              {sheet.suppliers
                .filter((s) => s.needed > 0)
                .map((s) => {
                  const belowMinimum = s.minimumOrder != null && s.suggestedTotal < s.minimumOrder;
                  return (
                    <li key={s.id} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <span className="flex flex-col">
                        <span className="font-medium">{s.name}</span>
                        <span className="opacity-70">
                          {s.needed} item{s.needed === 1 ? "" : "s"} · {s.orderInDays === 0 ? "order today" : `order on ${dayLabel(s.orderDate)}`} · arrives {dayLabel(s.deliveryDate)}
                        </span>
                        {belowMinimum ? (
                          <span className="font-medium text-amber-700 dark:text-amber-400">Below their minimum of {money(s.minimumOrder)}</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 font-semibold">{money(s.suggestedTotal)}</span>
                    </li>
                  );
                })}
            </ul>
          ) : null}

          <ListSearch listId="order-all-lines" count={sheet.lines.length} placeholder="Search items or suppliers" />
          <ul id="order-all-lines" className="flex flex-col gap-2">
            {sheet.lines.map((l) => (
              <li key={l.supplierItemId} className={`${cardClass} flex items-center justify-between gap-3`}>
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{l.itemName}</span>
                  <span className="text-sm opacity-70">
                    {l.supplierName} · {l.description}
                    {l.packDescription ? ` · ${l.packDescription}` : ""}
                  </span>
                  <span className={`text-sm ${l.runsShort && l.suggested > 0 ? "font-semibold text-red-600 dark:text-red-400" : "opacity-70"}`}>
                    {l.counted ? `${qty(l.onHand)} ${l.baseUnit ?? ""} on hand` : "Not counted yet"}
                    {l.par != null ? ` · par ${qty(l.par)}` : ""}
                    {l.onOrder > 0 ? ` · ${qty(l.onOrder)} on order` : ""}
                    {l.usagePerDay != null && !l.uncounted ? ` · uses about ${perDay(l.usagePerDay)} a day` : ""}
                    {l.runsShort && l.suggested > 0 ? " · runs out before this arrives" : ""}
                  </span>
                  {l.usualSupplier ? <span className="text-xs opacity-70">Usually bought from {l.usualSupplier}</span> : null}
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
            ))}
          </ul>
          <button type="submit" className={`${buttonClass} sticky bottom-20 md:bottom-4`}>
            Create the orders
          </button>
          <Link href={base} className="text-center text-sm underline">
            Cancel
          </Link>
        </form>
      )}
    </SiteShell>
  );
});
