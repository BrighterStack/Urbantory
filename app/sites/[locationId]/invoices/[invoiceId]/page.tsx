import { notFound } from "next/navigation";
import { Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage, smallInputClass } from "@/components/ui";
import { COST_GROUPS, listCountUnits, listSuppliers } from "@/lib/data";
import { can } from "@/lib/db";
import { INVOICE_STATUS_LABEL, getInvoice, type InvoiceLineView } from "@/lib/invoices/data";
import { LINE_TYPES } from "@/lib/invoices/rules";
import { loadSite } from "@/lib/site";
import { PageInput } from "@/components/photo-input";
import { attachInvoiceFileAction, keepDuplicateAction, postInvoiceAction, rejectInvoiceAction, saveHeaderAction, saveLineAction, addProductFromLineAction } from "../actions";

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
      {!inv.hasFile ? (
        <form action={attachInvoiceFileAction} className="flex flex-wrap items-end gap-3 rounded-xl border border-line p-3">
          {hidden}
          <PageInput name="file" label="Keep the original with this invoice: a PDF, or a photo from your phone or computer" />
          <button type="submit" className={secondaryButtonClass}>
            Save it
          </button>
        </form>
      ) : null}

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
        <div className="sheet-wrap">
          <table className="sheet min-w-[54rem]">
            <thead>
              <tr>
                <th className="w-24">Kind</th>
                <th className="min-w-56">Description</th>
                <th className="w-24">Code</th>
                <th className="num w-16">Qty</th>
                <th className="w-16">Unit</th>
                <th className="num w-24">Unit price</th>
                <th className="num w-24">Total</th>
                <th className="w-48">Product in your catalog</th>
                {!locked ? <th className="w-28" /> : null}
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l) => (
                <LineRows key={l.id} line={l} locked={locked} hidden={hidden} products={inv.products} units={inv.supplierId ? units : []} />
              ))}
              {!locked ? <LineRows line={null} locked={false} hidden={hidden} products={inv.products} units={[]} /> : null}
            </tbody>
          </table>
        </div>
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

/** One invoice line as a table row, plus a second row underneath when something about it needs a look. */
function LineRows({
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
  const form = l ? `line-${l.id}` : "line-new";
  const canAddProduct = !locked && l && l.lineType === "item" && !l.supplierItemId && units.length > 0;
  const warn = "font-semibold text-amber-700 dark:text-amber-400";

  const notes = l ? (
    <>
      {problem ? <span className="font-semibold text-red-600 dark:text-red-400">{l.reviewReason}</span> : null}
      {l.suggestions.length > 0 ? <span className="opacity-80">Closest in your catalog: {l.suggestions.map((s) => s.label).join(" · ")}</span> : null}
      {l.priceFlagged ? (
        <span className={warn}>
          Price {l.priceChangePct != null && l.priceChangePct > 0 ? "up" : "down"} {Math.abs(l.priceChangePct ?? 0)}% from last time
        </span>
      ) : null}
      {l.threeWay && l.threeWay !== "ok" ? (
        <span className={flag && !l.priceFlagged ? warn : "text-muted"}>
          {THREE_WAY_LABEL[l.threeWay] ?? l.threeWay}
          {l.creditQty ? ` · credit for ${qty(l.creditQty)}` : ""}
        </span>
      ) : null}
      {l.lineType === "item" && l.convertedQty != null ? (
        <span className="text-muted">
          = {qty(l.convertedQty)} {l.baseUnit ?? ""}
          {l.itemName ? ` of ${l.itemName}` : ""}
        </span>
      ) : null}
    </>
  ) : null;
  const hasNotes = Boolean(l && (problem || l.suggestions.length > 0 || l.priceFlagged || (l.threeWay && l.threeWay !== "ok") || (l.lineType === "item" && l.convertedQty != null)));

  const first = locked ? (
    l ? (
      <tr>
        <td className="text capitalize">{l.lineType}</td>
        <td className="text font-medium">{l.description ?? "(no description)"}</td>
        <td className="text">{l.code ?? ""}</td>
        <td className="text num">{l.lineType === "item" ? qty(l.qty) : ""}</td>
        <td className="text">{l.unit ?? ""}</td>
        <td className="text num">{l.lineType === "item" ? money(l.unitPrice) : ""}</td>
        <td className="text num font-semibold">{money(l.lineTotal)}</td>
        <td className="text">{l.itemName ?? <span className="text-muted">—</span>}</td>
      </tr>
    ) : null
  ) : (
    <tr className={l ? "" : "new"}>
      <td>
        <select form={form} name="lineType" defaultValue={l?.lineType ?? "item"} aria-label="Kind" className="capitalize">
          {LINE_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </td>
      <td>
        <input form={form} name="description" maxLength={200} defaultValue={l?.description ?? ""} placeholder={l ? "" : "Add a line"} aria-label="Description" className="font-medium" />
      </td>
      <td>
        <input form={form} name="code" maxLength={60} defaultValue={l?.code ?? ""} aria-label="Code" />
      </td>
      <td className="num">
        <input form={form} name="qty" type="number" inputMode="decimal" step="any" defaultValue={l?.qty ?? ""} aria-label="Quantity" />
      </td>
      <td>
        <input form={form} name="unit" maxLength={12} defaultValue={l?.unit ?? ""} placeholder="CS" aria-label="Unit" />
      </td>
      <td className="num">
        <input form={form} name="unitPrice" type="number" inputMode="decimal" step="any" defaultValue={l?.unitPrice ?? ""} aria-label="Unit price" />
      </td>
      <td className="num">
        <input form={form} name="lineTotal" type="number" inputMode="decimal" step="0.01" required defaultValue={l?.lineTotal ?? ""} aria-label="Line total" className="font-semibold" />
      </td>
      <td>
        <select form={form} name="supplierItemId" defaultValue={l?.supplierItemId ?? ""} aria-label="Which product is this">
          <option value="">{products.length ? "Match automatically" : "Choose the supplier first"}</option>
          {[...products].sort((a, b) => rank(a.id) - rank(b.id)).map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </td>
      <td className="text">
        <form id={form} action={saveLineAction} className="flex gap-3 whitespace-nowrap">
          {hidden}
          {l ? <input type="hidden" name="lineId" value={l.id} /> : null}
          <button type="submit" className="font-medium text-brand underline">
            {l ? "Save" : "Add line"}
          </button>
          {l ? (
            <button type="submit" name="delete" value="1" formNoValidate className="text-red-700 underline dark:text-red-400">
              Remove
            </button>
          ) : null}
        </form>
      </td>
    </tr>
  );

  return (
    <>
      {first}
      {l && (hasNotes || canAddProduct) ? (
        <tr className="note">
          <td />
          <td colSpan={locked ? 7 : 8} className="text">
            <div className="flex flex-col gap-0.5 text-sm">{notes}</div>
            {canAddProduct ? (
              <details className="mt-1" open={Boolean(problem)}>
                <summary className="cursor-pointer text-sm font-medium underline">Not in your catalog? Add it from this line</summary>
                <form action={addProductFromLineAction} className="mt-2 flex flex-wrap items-end gap-2">
                  {hidden}
                  <input type="hidden" name="lineId" value={l.id} />
                  <label className="min-w-48 flex-1 text-xs font-medium">
                    Same as an item you already have?
                    <select name="itemId" defaultValue="" className={smallInputClass}>
                      <option value="">No, it is a new item</option>
                      {[...new Map(l.suggestions.map((s) => [s.itemId, s])).values()].map((s) => (
                        <option key={s.itemId} value={s.itemId}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="min-w-48 flex-1 text-xs font-medium">
                    Name for a new item
                    <input name="name" maxLength={120} defaultValue={l.description ?? ""} className={smallInputClass} />
                  </label>
                  <label className="w-28 text-xs font-medium">
                    Group
                    <select name="costGroup" defaultValue="food" className={`${smallInputClass} capitalize`}>
                      {COST_GROUPS.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="w-24 text-xs font-medium">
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
                    In a pack
                    <input name="unitsPerPack" type="number" inputMode="decimal" min="0" step="any" required className={smallInputClass} />
                  </label>
                  <button type="submit" className={secondaryButtonClass}>
                    Add to catalog and match
                  </button>
                  <span className="basis-full text-xs opacity-70">A new item is marked as needing review and does not feed plate costs until it is checked on its item page.</span>
                </form>
              </details>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}
