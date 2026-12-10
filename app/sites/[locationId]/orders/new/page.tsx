import Link from "next/link";
import { ListSearch } from "@/components/list-search";
import { OrderItemPick } from "@/components/order-item-pick";
import { OrderSheetTotals } from "@/components/order-sheet-totals";
import { Empty, SiteShell, buttonClass, cardClass, qty, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { getOrderSheetAll } from "@/lib/order-plan";
import { dayLabel } from "@/lib/ordering";
import { loadSite } from "@/lib/site";
import { createOrdersAction } from "../actions";

/**
 * A new order starts from items, not suppliers: first what the kitchen needs, then, per item,
 * where to buy it. The app splits the result into one order per supplier.
 */
export default sitePage(async function NewOrderPage({ params, searchParams }: PageProps<"/sites/[locationId]/orders/new">) {
  const { locationId } = await params;
  const { site, data: sheet } = await loadSite(locationId, async (q, s) => (can(s, "buyer", "manager", "admin") ? getOrderSheetAll(q, locationId) : null));
  const base = `/sites/${site.locationId}/orders`;
  const needed = sheet?.items.filter((i) => i.needQty > 0).length ?? 0;
  const perDay = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);

  return (
    <SiteShell site={site} title="New order" query={await searchParams} back={{ href: base, label: "Orders" }}>
      {!sheet ? (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can place orders.</p>
      ) : sheet.items.length === 0 ? (
        <Empty>No products to order yet. Add suppliers and say where each item is bought.</Empty>
      ) : (
        <form action={createOrdersAction} className="flex flex-col gap-3">
          <input type="hidden" name="locationId" value={site.locationId} />
          <p className="text-sm opacity-70">
            {needed > 0
              ? `${needed} item${needed === 1 ? " needs" : "s need"} ordering and ${needed === 1 ? "is" : "are"} filled in at the top.`
              : "Nothing is below its level right now."}{" "}
            Pick where to buy each one; one order is made per supplier.
          </p>

          <ListSearch listId="order-all-lines" count={sheet.items.length} placeholder="Search items or suppliers" />
          <ul id="order-all-lines" className="rows">
            {sheet.items.map((i) => (
              <li key={i.itemId} className={`${cardClass} flex flex-col gap-2`}>
                <span className="flex flex-col">
                  <span className="font-medium">{i.itemName}</span>
                  <span className={`text-sm ${i.runsShort ? "font-semibold text-red-600 dark:text-red-400" : "opacity-70"}`}>
                    {i.counted ? `${qty(i.onHand)} ${i.baseUnit ?? ""} on hand` : "Not counted yet"}
                    {i.par != null ? ` · par ${qty(i.par)}` : ""}
                    {i.onOrder > 0 ? ` · ${qty(i.onOrder)} on order` : ""}
                    {i.usagePerDay != null && i.counted ? ` · uses about ${perDay(i.usagePerDay)} a day` : ""}
                    {i.runsShort ? " · runs out before the next delivery" : ""}
                  </span>
                  <span className="text-sm font-medium">
                    {i.needQty > 0 ? `Need about ${qty(i.needQty)} ${i.baseUnit ?? ""}` : i.counted ? "Nothing needed" : "Count it to see what is needed"}
                  </span>
                  {/* Supplier names, so search finds an item by any supplier that sells it. */}
                  <span className="sr-only">{i.options.map((o) => o.supplierName).join(", ")}</span>
                </span>
                <OrderItemPick
                  unit={i.baseUnit ?? "unit"}
                  options={i.options.map((o) => ({
                    supplierItemId: o.supplierItemId,
                    supplierName: o.supplierName,
                    pack: o.packDescription ?? o.description,
                    packCost: o.packCost,
                    perUnit: o.perUnit,
                    arrives: dayLabel(o.deliveryDate),
                    packs: o.packs,
                    usual: o.usual,
                    cheapest: o.cheapest,
                  }))}
                />
              </li>
            ))}
          </ul>
          <OrderSheetTotals
            suppliers={sheet.suppliers}
            products={Object.fromEntries(sheet.items.flatMap((i) => i.options.map((o) => [o.supplierItemId, { supplierId: o.supplierId, packCost: o.packCost }])))}
          />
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
