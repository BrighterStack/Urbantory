import { notFound } from "next/navigation";
import { Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage, smallInputClass } from "@/components/ui";
import { COST_GROUPS, listCountUnits, listSuppliers } from "@/lib/data";
import { can } from "@/lib/db";
import { INVOICE_STATUS_LABEL, getInvoice, type InvoiceLineView } from "@/lib/invoices/data";
import { LINE_TYPES } from "@/lib/invoices/rules";
import { loadSite } from "@/lib/site";
import { keepDuplicateAction, postInvoiceAction, rejectInvoiceAction, saveHeaderAction, saveLineAction, addProductFromLineAction } from "../actions";

const THREE_WAY_LABEL: Record<string, string> = {
  ok: "Matches what was received",
  no_receipt: "No delivery to compare with",
  billed_not_received: "Billed but not received",
  billed_more_than_received: "Billed more than received",
  billed_less_than_received: "Billed less than received",
};

export default sitePage(async function InvoicePage({ params, searchParams }: PageProps<"/sites/[locationId]/invoices/[invoiceId]">) {
  const { locationId, invoiceId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => ({
    inv: await getInvoice(q, locationId, invoiceId),
    suppliers: (await listSuppliers(q, locationId)).filter((s) => s.active),
    units: await listCountUnits(q, locationId),
  }));
  const { inv, suppliers, units } = data;
  if (!inv) notFound();
  const base = `/sites/${site.locationId}/invoices`;
  const locked = inv.status === "posted" || inv.status === "rejected";
  const canApprove = !inv.needsApproval || can(site, "manager", "admin");
  const hidden = (
    <>
      <input type="hidden" name="locationId" value={site.locationId} />
      <input type="hidden" name="invoiceId" value={inv.id} />
    </>
  );
  const linesTotal = inv.lines.reduce((sum, l) => sum + l.lineTotal, 0);

  return (
    <SiteShell site={site} title={inv.supplierName ?? "New invoice"} query={await searchParams} back={{ href: base, label: "Invoices" }}>
      <p className="text-sm">
        <span className="font-semibold">{inv.status === "ready" && inv.needsApproval ? "Waiting for approval" : INVOICE_STATUS_LABEL[inv.status]}</span>
        <span className="opacity-70"> · added {inv.createdAt}</span>
        {inv.hasFile ? (
          <>
            {" · "}
            <a href={`${base}/${inv.id}/file`} target="_blank" rel="noopener" className="underline">
              Open the original
            </a>
          </>
        ) : null}
      </p>

      {inv.holdReason && !locked ? (
        <p role="alert" className="rounded-lg bg-red-600/10 p-3 text-sm text-red-700 dark:text-red-300">
          {inv.holdReason}
        </p>
      ) : null}

      {inv.status === "duplicate" ? (
        <div className="flex gap-2">
          <form action={keepDuplicateAction} className="flex-1">
            {hidden}
            <button type="submit" className={`${secondaryButtonClass} w-full`}>
              It is a different invoice: keep it
            </button>
          </form>
          <form action={rejectInvoiceAction} className="flex-1">
            {hidden}
            <button type="submit" className={`${buttonClass} w-full`}>
              Yes, a duplicate: reject
            </button>
          </form>
        </div>
      ) : null}

      <form action={saveHeaderAction} className={`${cardClass} flex flex-col gap-3`}>
        {hidden}
        <fieldset disabled={locked} className="flex flex-col gap-3">
          <Field label="Supplier" hint={inv.supplierNameRead && !inv.supplierId ? `The invoice says: ${inv.supplierNameRead}` : undefined}>
            <select name="supplierId" defaultValue={inv.supplierId ?? ""} className={inputClass}>
              <option value="">Choose…</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex gap-2">
            <Field label="Invoice number">
              <input name="invoiceNumber" maxLength={60} defaultValue={inv.invoiceNumber ?? ""} className={inputClass} />
            </Field>
            <Field label="Invoice date">
              <input name="invoiceDate" type="date" defaultValue={inv.invoiceDateIso ?? ""} className={inputClass} />
            </Field>
          </div>
          <Field label="Invoice total ($)" hint={`Lines add up to ${money(linesTotal)}.`}>
            <input name="total" type="number" inputMode="decimal" step="0.01" defaultValue={inv.total ?? ""} className={inputClass} />
          </Field>
          <Field label="Delivery this invoice is for" hint="Used to compare what was billed with what was received.">
            <select name="receiptId" defaultValue={inv.receiptId ?? ""} className={inputClass}>
              <option value="">None</option>
              {inv.receipts.map((r) => (
                <option key={r.id} value={r.id}>
                  Received {r.receivedAt}
                  {r.receiverName ? ` by ${r.receiverName}` : ""} · {r.lineCount} line{r.lineCount === 1 ? "" : "s"}
                </option>
              ))}
            </select>
          </Field>
          {!locked ? (
            <button type="submit" className={secondaryButtonClass}>
              Save and check again
            </button>
          ) : null}
        </fieldset>
      </form>

      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Lines</h2>
        {inv.lines.map((l) => (
          <LineCard key={l.id} line={l} locked={locked} hidden={hidden} products={inv.products} units={inv.supplierId ? units : []} />
        ))}
        {!locked ? <LineCard line={null} locked={false} hidden={hidden} products={inv.products} units={[]} /> : null}
      </section>

      {inv.status === "ready" ? (
        canApprove ? (
          <form action={postInvoiceAction}>
            {hidden}
            <button type="submit" className={`${buttonClass} w-full`}>
              {inv.needsApproval ? "Approve and post" : "Post invoice"}
            </button>
            <p className="mt-1 text-xs opacity-70">
              Posting updates prices and creates credits for anything billed but not received. It cannot be undone.
            </p>
          </form>
        ) : (
          <p className="text-sm opacity-70">All checks passed. A manager or admin needs to approve this invoice.</p>
        )
      ) : null}

      {!locked && inv.status !== "duplicate" ? (
        <form action={rejectInvoiceAction}>
          {hidden}
          <button type="submit" className={`${secondaryButtonClass} w-full text-red-700 dark:text-red-400`}>
            Reject this invoice
          </button>
        </form>
      ) : null}
    </SiteShell>
  );
});

function LineCard({
  line: l,
  locked,
  hidden,
  products,
  units,
}: {
  line: InvoiceLineView | null;
  locked: boolean;
  hidden: React.ReactNode;
  products: { id: string; label: string }[];
  /** Count units to offer when adding this line to the catalog. Empty hides that form. */
  units: string[];
}) {
  const problem = l?.needsReview;
  // Suggested products go to the top of the list.
  const suggested = (l?.suggestions ?? []).filter((s) => s.sameSupplier).map((s) => s.supplierItemId);
  const rank = (id: string) => (suggested.includes(id) ? suggested.indexOf(id) : suggested.length);
  const flag = l && (l.priceFlagged || l.threeWay === "billed_not_received" || l.threeWay === "billed_more_than_received");
  const summary = l ? (
    <div className="flex items-start justify-between gap-3">
      <span className="flex min-w-0 flex-col">
        <span className="font-medium">{l.description ?? "(no description)"}</span>
        <span className="text-sm opacity-70">
          {l.lineType !== "item" ? <span className="capitalize">{l.lineType}</span> : null}
          {l.lineType === "item" ? (
            <>
              {l.code ? `${l.code} · ` : ""}
              {qty(l.qty)} {l.unit ?? ""} × {money(l.unitPrice)}
              {l.itemName ? ` · ${l.itemName}` : ""}
              {l.convertedQty != null ? ` · = ${qty(l.convertedQty)} ${l.baseUnit ?? ""}` : ""}
            </>
          ) : null}
        </span>
        {problem ? <span className="text-sm font-semibold text-red-600 dark:text-red-400">{l.reviewReason}</span> : null}
        {l.suggestions.length > 0 ? (
          <span className="text-sm opacity-80">
            Closest in your catalog: {l.suggestions.map((s) => s.label).join(" · ")}
          </span>
        ) : null}
        {l.priceFlagged ? (
          <span className="text-sm font-semibold text-amber-700 dark:text-amber-400">
            Price {l.priceChangePct != null && l.priceChangePct > 0 ? "up" : "down"} {Math.abs(l.priceChangePct ?? 0)}% from last time
          </span>
        ) : null}
        {l.threeWay && l.threeWay !== "ok" ? (
          <span className={`text-sm ${flag && !l.priceFlagged ? "font-semibold text-amber-700 dark:text-amber-400" : "opacity-70"}`}>
            {THREE_WAY_LABEL[l.threeWay] ?? l.threeWay}
            {l.creditQty ? ` · credit for ${qty(l.creditQty)}` : ""}
          </span>
        ) : null}
      </span>
      <span className="shrink-0 font-semibold">{money(l.lineTotal)}</span>
    </div>
  ) : (
    <span className="font-medium">Add a line</span>
  );
  if (locked) return <div className={cardClass}>{summary}</div>;

  return (
    <details className={`${cardClass} ${problem ? "border-red-600/50" : ""}`} open={Boolean(problem)}>
      <summary className="cursor-pointer list-none">{summary}</summary>
      <form action={saveLineAction} className="mt-3 flex flex-col gap-2">
        {hidden}
        {l ? <input type="hidden" name="lineId" value={l.id} /> : null}
        <div className="flex gap-2">
          <label className="w-28 text-xs font-medium">
            Kind
            <select name="lineType" defaultValue={l?.lineType ?? "item"} className={`${smallInputClass} capitalize`}>
              {LINE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label className="flex-1 text-xs font-medium">
            Description
            <input name="description" maxLength={200} defaultValue={l?.description ?? ""} className={smallInputClass} />
          </label>
        </div>
        <div className="flex gap-2">
          <label className="flex-1 text-xs font-medium">
            Code
            <input name="code" maxLength={60} defaultValue={l?.code ?? ""} className={smallInputClass} />
          </label>
          <label className="w-16 text-xs font-medium">
            Qty
            <input name="qty" type="number" inputMode="decimal" step="any" defaultValue={l?.qty ?? ""} className={smallInputClass} />
          </label>
          <label className="w-16 text-xs font-medium">
            Unit
            <input name="unit" maxLength={12} defaultValue={l?.unit ?? ""} placeholder="CS" className={smallInputClass} />
          </label>
        </div>
        <div className="flex gap-2">
          <label className="flex-1 text-xs font-medium">
            Unit price ($)
            <input name="unitPrice" type="number" inputMode="decimal" step="any" defaultValue={l?.unitPrice ?? ""} className={smallInputClass} />
          </label>
          <label className="flex-1 text-xs font-medium">
            Line total ($)
            <input name="lineTotal" type="number" inputMode="decimal" step="0.01" required defaultValue={l?.lineTotal ?? ""} className={smallInputClass} />
          </label>
        </div>
        <label className="text-xs font-medium">
          Which product is this? (item lines only)
          <select name="supplierItemId" defaultValue={l?.supplierItemId ?? ""} className={smallInputClass}>
            <option value="">{products.length ? "Match automatically" : "Choose the supplier first"}</option>
            {[...products].sort((a, b) => rank(a.id) - rank(b.id)).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex gap-2">
          <button type="submit" className={`${secondaryButtonClass} flex-1`}>
            {l ? "Save line" : "Add line"}
          </button>
          {l ? (
            <button type="submit" name="delete" value="1" formNoValidate className={`${secondaryButtonClass} text-red-700 dark:text-red-400`}>
              Remove
            </button>
          ) : null}
        </div>
      </form>
      {l && l.lineType === "item" && !l.supplierItemId && units.length > 0 ? (
        <form action={addProductFromLineAction} className="mt-3 flex flex-col gap-2 border-t border-black/10 pt-3 dark:border-white/15">
          {hidden}
          <input type="hidden" name="lineId" value={l.id} />
          <span className="text-sm font-semibold">Not in your catalog? Add it from this line</span>
          <label className="text-xs font-medium">
            Is it the same as an item you already have?
            <select name="itemId" defaultValue="" className={smallInputClass}>
              <option value="">No, it is a new item</option>
              {[...new Map(l.suggestions.map((s) => [s.itemId, s])).values()].map((s) => (
                <option key={s.itemId} value={s.itemId}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium">
            Name for a new item
            <input name="name" maxLength={120} defaultValue={l.description ?? ""} className={smallInputClass} />
          </label>
          <div className="flex gap-2">
            <label className="flex-1 text-xs font-medium">
              Group
              <select name="costGroup" defaultValue="food" className={`${smallInputClass} capitalize`}>
                {COST_GROUPS.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex-1 text-xs font-medium">
              Counted in
              <select name="unit" defaultValue={units[0]} className={smallInputClass}>
                {units.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </label>
            <label className="w-24 text-xs font-medium">
              How many in a pack
              <input name="unitsPerPack" type="number" inputMode="decimal" min="0" step="any" required className={smallInputClass} />
            </label>
          </div>
          <span className="text-xs opacity-70">A new item is marked as needing review and does not feed plate costs until it is checked on its item page.</span>
          <button type="submit" className={secondaryButtonClass}>
            Add to catalog and match this line
          </button>
        </form>
      ) : null}
    </details>
  );
}
