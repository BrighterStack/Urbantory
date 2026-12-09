import Link from "next/link";
import { READABLE_ACCEPT } from "@/lib/upload";
import { Empty, SiteShell, buttonClass, cardClass, inputClass, money, secondaryButtonClass, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { INVOICE_STATUS_LABEL, listInvoices } from "@/lib/invoices/data";
import { readerConfigured } from "@/lib/invoices/read";
import { loadSite } from "@/lib/site";

export default sitePage(async function InvoicesPage({ params, searchParams }: PageProps<"/sites/[locationId]/invoices">) {
  const { locationId } = await params;
  const query = await searchParams;
  const search = typeof query.q === "string" ? query.q.slice(0, 80) : "";
  const { site, data: invoices } = await loadSite(locationId, async (q, s) =>
    can(s, "buyer", "manager", "admin") ? listInvoices(q, locationId, search) : [],
  );
  const base = `/sites/${site.locationId}/invoices`;
  const allowed = can(site, "buyer", "manager", "admin");

  return (
    <SiteShell site={site} title="Invoices" query={query}>
      {!allowed ? (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can see invoices.</p>
      ) : (
        <>
          <form action={`${base}/upload`} method="post" encType="multipart/form-data" className={`${cardClass} flex flex-col gap-3`}>
            <h2 className="font-semibold">Add an invoice</h2>
            <p className="text-sm opacity-70">
              {readerConfigured()
                ? "Upload the supplier's PDF or a photo. It is read for you, then checked. Reading takes up to a minute."
                : "Upload the supplier's PDF or a photo to keep with the invoice, then type in the lines. (Automatic reading is not switched on yet.)"}
            </p>
            <input type="file" name="file" accept={READABLE_ACCEPT} className={inputClass} />
            <button type="submit" className={buttonClass}>
              Add invoice
            </button>
          </form>

          <form method="get" className="flex gap-2">
            <input name="q" defaultValue={search} placeholder="Search supplier or invoice number" className={inputClass} />
            <button type="submit" className={secondaryButtonClass}>
              Search
            </button>
          </form>

          {invoices.length === 0 ? <Empty>{search ? "No invoices match." : "No invoices yet."}</Empty> : null}
          <ul className="flex flex-col gap-2">
            {invoices.map((i) => {
              const attention = i.status === "held" || i.status === "in_review" || i.status === "duplicate";
              return (
                <li key={i.id}>
                  <Link href={`${base}/${i.id}`} className={`${cardClass} flex items-center justify-between gap-3 hover:bg-black/5 dark:hover:bg-white/10`}>
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium">{i.supplierName ?? "Unknown supplier"}</span>
                      <span className="text-sm opacity-70">
                        {i.invoiceNumber ? `#${i.invoiceNumber} · ` : ""}
                        {i.invoiceDate ?? `added ${i.createdAt}`} · {money(i.total)}
                        {i.flagCount > 0 ? ` · ${i.flagCount} flagged` : ""}
                      </span>
                    </span>
                    <span className={`shrink-0 text-right text-sm font-semibold ${attention ? "text-red-600 dark:text-red-400" : ""}`}>
                      {i.status === "ready" && i.needsApproval ? "Waiting for approval" : INVOICE_STATUS_LABEL[i.status]}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </SiteShell>
  );
});
