import Link from "next/link";
import { Empty, SiteShell, buttonClass, cardClass, money, sitePage } from "@/components/ui";
import { STATUS_LABEL, listOrders, listSuppliers } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";

export default sitePage(async function OrdersPage({ params, searchParams }: PageProps<"/sites/[locationId]/orders">) {
  const { locationId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => ({
    suppliers: (await listSuppliers(q, locationId)).filter((s) => s.active),
    orders: await listOrders(q, locationId),
  }));
  const base = `/sites/${site.locationId}/orders`;
  const canOrder = can(site, "buyer", "manager", "admin");

  return (
    <SiteShell site={site} title="Orders" query={await searchParams}>
      {canOrder ? (
        <section className="flex flex-col gap-2">
          <Link href={`${base}/new`} className={`${buttonClass} text-center`}>
            New order
          </Link>
          <p className="text-sm opacity-70">Starts from what needs ordering across every supplier, then makes one order per supplier.</p>
          {data.suppliers.length === 0 ? <Empty>Add a supplier first.</Empty> : null}
          {data.suppliers.length > 0 ? (
            <details>
              <summary className="cursor-pointer text-sm underline">Or order from one supplier</summary>
              <ul className="mt-2 grid grid-cols-2 gap-2">
                {data.suppliers.map((s) => (
                  <li key={s.id}>
                    <Link href={`${base}/new/${s.id}`} className={`${cardClass} flex h-full flex-col hover:bg-black/5 dark:hover:bg-white/10`}>
                      <span className="font-medium">{s.name}</span>
                      <span className="text-sm opacity-70">
                        {s.itemCount} product{s.itemCount === 1 ? "" : "s"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      ) : (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can place orders.</p>
      )}

      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Orders</h2>
        {data.orders.length === 0 ? <Empty>No orders yet.</Empty> : null}
        <ul className="rows">
          {data.orders.map((o) => (
            <li key={o.id}>
              <Link href={`${base}/${o.id}`} className={`${cardClass} flex items-center justify-between gap-3 hover:bg-black/5 dark:hover:bg-white/10`}>
                <span className="flex flex-col">
                  <span className="font-medium">{o.supplierName}</span>
                  <span className="text-sm opacity-70">
                    {o.createdAt} · {o.lineCount} line{o.lineCount === 1 ? "" : "s"} · {money(o.total)}
                    {o.expectedDate ? ` · due ${o.expectedDate}` : ""}
                  </span>
                </span>
                <span className={`text-right text-sm font-semibold ${o.isLate ? "text-red-600 dark:text-red-400" : ""}`}>
                  {o.isLate ? "Late" : STATUS_LABEL[o.status]}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </SiteShell>
  );
});
