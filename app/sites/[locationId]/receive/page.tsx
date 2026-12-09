import Link from "next/link";
import { Empty, SiteShell, cardClass, sitePage } from "@/components/ui";
import { STATUS_LABEL, listOrders, listReceipts, listSuppliers } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";

export default sitePage(async function ReceivePage({ params, searchParams }: PageProps<"/sites/[locationId]/receive">) {
  const { locationId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => ({
    expected: await listOrders(q, locationId, true),
    suppliers: (await listSuppliers(q, locationId)).filter((s) => s.active && s.itemCount > 0),
    recent: await listReceipts(q, locationId),
  }));
  const base = `/sites/${site.locationId}/receive`;
  const canReceive = can(site, "receiver", "buyer", "manager", "admin");

  return (
    <SiteShell site={site} title="Receive" query={await searchParams}>
      {!canReceive ? <p className="text-sm opacity-70">Only a receiver, buyer, manager or admin can receive deliveries.</p> : null}

      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Expected deliveries</h2>
        {data.expected.length === 0 ? <Empty>Nothing on order right now.</Empty> : null}
        <ul className="rows">
          {data.expected.map((o) => {
            const inner = (
              <>
                <span className="flex flex-col">
                  <span className="text-lg font-medium">{o.supplierName}</span>
                  <span className="text-sm opacity-70">
                    {o.lineCount} line{o.lineCount === 1 ? "" : "s"}
                    {o.expectedDate ? ` · due ${o.expectedDate}` : " · no delivery date"}
                    {o.status === "approved" ? ` · ${STATUS_LABEL.approved.toLowerCase()}` : ""}
                  </span>
                </span>
                <span className={`text-sm font-semibold ${o.isLate ? "text-red-600 dark:text-red-400" : ""}`}>
                  {o.isLate ? "Late" : o.isToday ? "Today" : ""}
                </span>
              </>
            );
            const className = `${cardClass} flex items-center justify-between gap-3`;
            return (
              <li key={o.id}>
                {canReceive ? (
                  <Link href={`${base}/order/${o.id}`} className={`${className} hover:bg-black/5 dark:hover:bg-white/10`}>
                    {inner}
                  </Link>
                ) : (
                  <div className={className}>{inner}</div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {canReceive && data.suppliers.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">A delivery with no order</h2>
          <ul className="grid grid-cols-2 gap-2">
            {data.suppliers.map((s) => (
              <li key={s.id}>
                <Link href={`${base}/supplier/${s.id}`} className={`${cardClass} block font-medium hover:bg-black/5 dark:hover:bg-white/10`}>
                  {s.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Recently received</h2>
        {data.recent.length === 0 ? <Empty>No deliveries received yet.</Empty> : null}
        <ul className="rows">
          {data.recent.map((r) => (
            <li key={r.id}>
              <Link href={`/sites/${site.locationId}/receive/${r.id}`} className={`${cardClass} flex items-center justify-between gap-3 hover:bg-black/5 dark:hover:bg-white/10`}>
              <span className="flex flex-col">
                <span className="font-medium">{r.supplierName}</span>
                <span className="text-sm opacity-70">
                  {r.receivedAt}
                  {r.receiverName ? ` · ${r.receiverName}` : ""} · {r.lineCount} line{r.lineCount === 1 ? "" : "s"}
                  {r.photoCount > 0 ? ` · ${r.photoCount} photo${r.photoCount === 1 ? "" : "s"}` : ""}
                </span>
              </span>
              {r.problemCount > 0 ? (
                <span className="text-sm font-semibold text-red-600 dark:text-red-400">
                  {r.problemCount} problem{r.problemCount === 1 ? "" : "s"}
                </span>
              ) : null}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </SiteShell>
  );
});
