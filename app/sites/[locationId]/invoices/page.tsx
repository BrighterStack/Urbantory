import Link from "next/link";
import { InvoiceUpload, RefreshWhile } from "@/components/invoice-upload";
import { Empty, SiteShell, buttonClass, cardClass, inputClass, money, secondaryButtonClass, sitePage } from "@/components/ui";
import { listSuppliers } from "@/lib/data";
import { can } from "@/lib/db";
import { INVOICE_PAGE_SIZE, INVOICE_STATUS_LABEL, INVOICE_VIEWS, countInvoices, listAwaitedInvoices, listInvoices, type AwaitedInvoice, type InvoiceView } from "@/lib/invoices/data";
import { MAX_BATCH, listUploads, type UploadRow } from "@/lib/invoices/batch";
import { readerConfigured } from "@/lib/invoices/read";
import { loadSite } from "@/lib/site";
import { clearUploadsAction } from "./actions";

const VIEW_LABEL: Record<InvoiceView, string> = { todo: "To do", posted: "Posted", set_aside: "Duplicates and rejected", all: "All" };

/** The files of a batch: what is still being read, what is ready, and what could not be used. */
function Uploads({ rows, base, locationId }: { rows: UploadRow[]; base: string; locationId: string }) {
  if (rows.length === 0) return null;
  const left = rows.filter((r) => r.status === "waiting" || r.status === "reading").length;
  const label = { waiting: "Waiting", reading: "Reading…", done: "Added", failed: "Not added" };
  return (
    <section className="flex flex-col gap-2">
      <RefreshWhile active={left > 0} />
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-sm font-medium">
          {left > 0 ? `Reading your invoices: ${rows.length - left} of ${rows.length} done. You can leave this page.` : `All ${rows.length} uploaded files are done.`}
        </p>
        {left < rows.length ? (
          <form action={clearUploadsAction}>
            <input type="hidden" name="locationId" value={locationId} />
            <button type="submit" className={secondaryButtonClass}>
              Clear finished
            </button>
          </form>
        ) : null}
      </div>
      <div className="sheet-wrap max-h-80 overflow-y-auto">
        <table className="sheet">
          <thead>
            <tr>
              <th>File</th>
              <th>Invoice</th>
              <th className="num">Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="text">
                  <span className="block max-w-56 truncate">{r.fileName}</span>
                </td>
                <td className="text">
                  {r.invoiceId ? (
                    <Link href={`${base}/${r.invoiceId}`} className="font-medium hover:underline">
                      {r.supplierName ?? "Unknown supplier"}
                      {r.invoiceNumber ? ` · ${r.invoiceNumber}` : ""}
                    </Link>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
                <td className="text num">{r.total == null ? "—" : money(r.total)}</td>
                <td className={`text ${r.status === "failed" ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>
                  {label[r.status]}
                  {r.note ? <span className="block text-xs font-normal text-muted">{r.note}</span> : null}
                  {r.status === "waiting" ? (
                    <form action={clearUploadsAction}>
                      <input type="hidden" name="locationId" value={locationId} />
                      <input type="hidden" name="uploadId" value={r.id} />
                      <button type="submit" className="text-xs underline">
                        Don&apos;t add
                      </button>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Deliveries that came in but whose invoice has not: what to chase, longest wait first. */
function Awaited({ rows, base, siteBase }: { rows: AwaitedInvoice[]; base: string; siteBase: string }) {
  if (rows.length === 0) return <Empty>Not waiting for anything. A delivery shows here from the moment it is received until its invoice is added.</Empty>;
  return (
    <>
      <p className="text-sm text-muted">Deliveries that were received but have no invoice yet. Each one leaves this list when its invoice is added and matched to the delivery.</p>
      <div className="sheet-wrap">
        <table className="sheet min-w-[44rem]">
          <thead>
            <tr>
              <th>Supplier</th>
              <th>Received</th>
              <th>Waiting</th>
              <th className="num">Order total</th>
              <th>Contact</th>
              <th>Maybe this one</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.receiptId}>
                <td className="text">
                  <Link href={`${siteBase}/receive/${r.receiptId}`} className="font-medium hover:underline">
                    {r.supplierName}
                  </Link>
                </td>
                <td className="text whitespace-nowrap">
                  {r.receivedOn}
                  {r.receiverName ? <span className="block text-xs text-muted">by {r.receiverName}</span> : null}
                </td>
                <td className={`text whitespace-nowrap ${r.overdue ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>{r.days === 0 ? "Today" : `${r.days} day${r.days === 1 ? "" : "s"}`}</td>
                <td className="text num">
                  {r.orderId && r.orderTotal != null ? (
                    <Link href={`${siteBase}/orders/${r.orderId}`} className="hover:underline">
                      {money(r.orderTotal)}
                    </Link>
                  ) : (
                    <span className="text-muted">{r.orderId ? "—" : "No order"}</span>
                  )}
                </td>
                <td className="text">
                  {r.supplierPhone ? (
                    <a href={`tel:${r.supplierPhone}`} className="block whitespace-nowrap hover:underline">
                      {r.supplierPhone}
                    </a>
                  ) : null}
                  {r.supplierEmail ? (
                    <a href={`mailto:${r.supplierEmail}`} className="block hover:underline">
                      {r.supplierEmail}
                    </a>
                  ) : null}
                  {!r.supplierPhone && !r.supplierEmail ? <span className="text-muted">—</span> : null}
                </td>
                <td className="text">
                  {r.maybe ? (
                    <Link href={`${base}/${r.maybe.id}`} className="underline">
                      {r.maybe.number ?? "Open invoice"}
                    </Link>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default sitePage(async function InvoicesPage({ params, searchParams }: PageProps<"/sites/[locationId]/invoices">) {
  const { locationId } = await params;
  const query = await searchParams;
  const one = (k: string) => (typeof query[k] === "string" ? (query[k] as string).slice(0, 80) : "");
  const search = one("q");
  const supplierId = one("supplier");
  const from = one("from");
  const to = one("to");
  // Searching or filtering looks through everything unless a view was picked.
  const asked = one("view") as InvoiceView;
  const view: InvoiceView = INVOICE_VIEWS.includes(asked) ? asked : search || supplierId || from || to ? "all" : "todo";
  const showAwaited = one("view") === "waiting";
  const page = Math.max(1, Number.parseInt(one("page"), 10) || 1);
  const filter = { search, view, supplierId, from, to, page };
  const { site, data } = await loadSite(locationId, async (q, s) =>
    can(s, "buyer", "manager", "admin")
      ? { invoices: await listInvoices(q, locationId, filter), counts: await countInvoices(q, locationId, filter), suppliers: await listSuppliers(q, locationId), uploads: await listUploads(q, locationId), awaited: await listAwaitedInvoices(q, locationId) }
      : null,
  );
  const invoices = data?.invoices ?? [];
  const counts = data?.counts ?? { matching: 0, total: 0, todo: 0, posted: 0, setAside: 0 };
  const filtered = Boolean(search || supplierId || from || to);
  const link = (change: Record<string, string>) => {
    const next = { q: search, supplier: supplierId, from, to, view, ...change };
    const qs = new URLSearchParams(Object.entries(next).filter(([, v]) => v));
    return `/sites/${site.locationId}/invoices?${qs}`;
  };
  const viewCount: Record<InvoiceView, number | null> = { todo: counts.todo, posted: counts.posted, set_aside: counts.setAside, all: counts.todo + counts.posted + counts.setAside };
  const awaited = data?.awaited ?? [];
  const pages = Math.max(1, Math.ceil(counts.matching / INVOICE_PAGE_SIZE));
  const base = `/sites/${site.locationId}/invoices`;
  const allowed = can(site, "buyer", "manager", "admin");

  return (
    <SiteShell site={site} title="Invoices" query={query}>
      {!allowed ? (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can see invoices.</p>
      ) : (
        <>
          <InvoiceUpload action={`${base}/upload`} batchAction={`${base}/batch`} maxBatch={MAX_BATCH} readerOn={readerConfigured()} classes={{ card: cardClass, input: inputClass, button: buttonClass, secondary: secondaryButtonClass }} />
          <Uploads rows={data?.uploads ?? []} base={base} locationId={locationId} />

          <div className="-mx-3 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none]">
            {INVOICE_VIEWS.map((v) => (
              <Link key={v} href={link({ view: v })} className={`${secondaryButtonClass} whitespace-nowrap ${view === v && !showAwaited ? "!border-brand !bg-brand !text-brand-ink" : ""}`}>
                {VIEW_LABEL[v]}
                {filtered ? "" : ` (${viewCount[v]})`}
              </Link>
            ))}
            <Link href={`${base}?view=waiting`} className={`${secondaryButtonClass} whitespace-nowrap ${showAwaited ? "!border-brand !bg-brand !text-brand-ink" : awaited.some((a) => a.overdue) ? "!border-red-600/40 text-red-700 dark:text-red-400" : ""}`}>
              Waiting for invoice ({awaited.length})
            </Link>
          </div>

          {showAwaited ? (
            <Awaited rows={awaited} base={base} siteBase={`/sites/${site.locationId}`} />
          ) : (
            <>
              <form method="get" className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="view" value={filtered || view !== "todo" ? view : ""} />
                <label className="min-w-56 flex-[2] text-xs font-medium">
                  Search
                  <input name="q" type="search" defaultValue={search} placeholder="Supplier, invoice number, product, code or amount" className={inputClass} />
                </label>
                <label className="min-w-40 flex-1 text-xs font-medium">
                  Supplier
                  <select name="supplier" defaultValue={supplierId} className={inputClass}>
                    <option value="">All suppliers</option>
                    {(data?.suppliers ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-medium">
                  From
                  <input name="from" type="date" defaultValue={from} className={inputClass} />
                </label>
                <label className="text-xs font-medium">
                  To
                  <input name="to" type="date" defaultValue={to} className={inputClass} />
                </label>
                <button type="submit" className={`${secondaryButtonClass} py-2.5`}>
                  Search
                </button>
                {filtered ? (
                  <Link href={base} className="py-2.5 text-sm underline">
                    Clear
                  </Link>
                ) : null}
              </form>

              <p className="text-sm text-muted">
                {counts.matching} invoice{counts.matching === 1 ? "" : "s"} · {money(counts.total)} in total
                {pages > 1 ? ` · page ${Math.min(page, pages)} of ${pages}` : ""}
              </p>

              {invoices.length === 0 ? (
                <Empty>{filtered ? "No invoices match." : view === "todo" ? "Nothing waiting. Posted invoices are under Posted." : "No invoices here."}</Empty>
              ) : (
                <div className="sheet-wrap">
                  <table className="sheet min-w-[40rem]">
                    <thead>
                      <tr>
                        <th>Supplier</th>
                        <th>Invoice #</th>
                        <th>Date</th>
                        <th className="num">Total</th>
                        <th>Flags</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoices.map((i) => {
                        const attention = i.status === "held" || i.status === "in_review" || i.status === "duplicate";
                        return (
                          <tr key={i.id} className={i.status === "rejected" ? "off" : ""}>
                            <td className="text">
                              <Link href={`${base}/${i.id}`} className="font-medium hover:underline">
                                {i.supplierName ?? "Unknown supplier"}
                              </Link>
                            </td>
                            <td className="text">{i.invoiceNumber ?? <span className="text-muted">—</span>}</td>
                            <td className="text whitespace-nowrap">{i.invoiceDate ?? <span className="text-muted">added {i.createdAt}</span>}</td>
                            <td className="text num font-semibold">{money(i.total)}</td>
                            <td className={`text whitespace-nowrap ${i.flagCount > 0 ? "text-amber-700 dark:text-amber-400" : "text-muted"}`}>{i.flagCount > 0 ? `${i.flagCount} flagged` : "—"}</td>
                            <td className={`text whitespace-nowrap ${attention ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>
                              {i.status === "ready" && i.needsApproval ? "Waiting for approval" : INVOICE_STATUS_LABEL[i.status]}
                              {attention && i.holdReason ? <span className="block max-w-64 truncate text-xs font-normal text-muted">{i.holdReason}</span> : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {pages > 1 ? (
                <div className="flex items-center justify-between text-sm">
                  {page > 1 ? (
                    <Link href={link({ page: String(page - 1) })} className={secondaryButtonClass}>
                      ← Newer
                    </Link>
                  ) : (
                    <span />
                  )}
                  {page < pages ? (
                    <Link href={link({ page: String(page + 1) })} className={secondaryButtonClass}>
                      Older →
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </>
      )}
    </SiteShell>
  );
});
