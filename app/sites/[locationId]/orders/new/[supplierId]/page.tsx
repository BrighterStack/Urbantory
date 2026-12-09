import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, sitePage, smallInputClass } from "@/components/ui";
import { getOrderSheet, getOrderWarnings, getSupplier, packCost } from "@/lib/data";
import { loadSite } from "@/lib/site";
import { createOrderAction } from "../../actions";

export default sitePage(async function NewOrderPage({
  params,
  searchParams,
}: PageProps<"/sites/[locationId]/orders/new/[supplierId]">) {
  const { locationId, supplierId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => {
    const supplier = await getSupplier(q, locationId, supplierId);
    if (!supplier) return null;
    return {
      supplier,
      lines: await getOrderSheet(q, locationId, supplierId),
      warnings: await getOrderWarnings(q, locationId, supplierId),
    };
  });
  if (!data) notFound();
  const { supplier, lines, warnings } = data;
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
          <input type="hidden" name="locationId" value={site.locationId} />
          <input type="hidden" name="supplierId" value={supplier.id} />
          <p className="text-sm opacity-70">
            Amounts are filled in to bring each item back up to par. Change any of them. Amounts are in packs.
          </p>
          <p className={`text-sm ${belowMinimum ? "rounded-lg bg-amber-500/15 p-3" : "opacity-70"}`}>
            Filled-in order comes to about {money(suggestedTotal)}.
            {supplier.minimumOrder != null ? ` This supplier's minimum is ${money(supplier.minimumOrder)}.` : ""}
            {belowMinimum ? " You are below it." : ""}
          </p>
          <ul className="flex flex-col gap-2">
            {lines.map((l) => {
              const below = l.par != null && l.onHand < l.par;
              return (
                <li key={l.supplierItemId} className={`${cardClass} flex items-center justify-between gap-3`}>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{l.itemName}</span>
                    <span className="text-sm opacity-70">
                      {l.description}
                      {l.packDescription ? ` · ${l.packDescription}` : ""} · {money(packCost(l))}/pack
                    </span>
                    <span className={`text-sm ${below ? "font-semibold text-red-600 dark:text-red-400" : "opacity-70"}`}>
                      {l.counted || l.onHand > 0 ? `${qty(l.onHand)} ${l.baseUnit ?? ""} on hand` : "not counted yet"}
                      {l.par != null ? ` · par ${qty(l.par)}` : " · no par"}
                      {l.onOrder > 0 ? ` · ${qty(l.onOrder)} on order` : ""}
                    </span>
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
            <input name="expectedDate" type="date" className={inputClass} />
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
