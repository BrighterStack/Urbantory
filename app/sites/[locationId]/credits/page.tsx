import { KeepTyped } from "@/components/keep-typed";
import { Empty, SiteShell, money, qty, secondaryButtonClass, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { listSuppliers } from "@/lib/data";
import { MANUAL_CREDIT_REASONS, listCredits } from "@/lib/invoices/data";
import { loadSite } from "@/lib/site";
import { addCreditAction, setCreditStatusAction } from "../invoices/actions";

const REASON: Record<string, string> = {
  short: "Short",
  damaged: "Damaged",
  wrong_item: "Wrong item",
  substitution: "Substitution",
  refused: "Refused at the door",
  billed_not_received: "Billed but not received",
  price: "Price",
  other: "Other",
};
const STATUS: Record<string, string> = { open: "To request", requested: "Requested", received: "Credit received", void: "Cancelled" };
const NEXT: Record<string, { status: string; label: string }[]> = {
  open: [{ status: "requested", label: "I asked the supplier" }, { status: "void", label: "Not needed" }],
  requested: [{ status: "received", label: "Credit received" }, { status: "open", label: "Back to open" }],
  received: [],
  void: [{ status: "open", label: "Reopen" }],
};

export default sitePage(async function CreditsPage({ params, searchParams }: PageProps<"/sites/[locationId]/credits">) {
  const { locationId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => ({
    credits: await listCredits(q, locationId),
    suppliers: (await listSuppliers(q, locationId)).filter((s) => s.active),
  }));
  const { credits, suppliers } = data;
  const canEdit = can(site, "buyer", "manager", "admin");
  const open = credits.filter((c) => c.status === "open" || c.status === "requested");
  const owed = open.reduce((sum, c) => sum + (c.amount ?? 0), 0);

  return (
    <SiteShell site={site} title="Credits" query={await searchParams}>
      <p className="text-sm opacity-70">
        Money suppliers owe back. Refused deliveries and anything billed but not received are added for you; add anything else (damaged,
        wrong item, a price that was not agreed) below.
        {open.length > 0 ? ` ${open.length} open, about ${money(owed)}.` : ""}
      </p>
      {credits.length === 0 && !(canEdit && suppliers.length > 0) ? <Empty>No credits.</Empty> : null}
      {credits.length > 0 || (canEdit && suppliers.length > 0) ? (
        <div className="sheet-wrap">
          <table className="sheet min-w-[52rem]">
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Reason</th>
                <th>What for</th>
                <th className="num w-20">Qty</th>
                <th className="num w-28">Amount</th>
                <th>Status</th>
                <th>Date</th>
                {canEdit ? <th>Next step</th> : null}
              </tr>
            </thead>
            <tbody>
              {canEdit && suppliers.length > 0 ? (
                <tr className="new">
                  <td>
                    <select form="credit-new" name="supplierId" required defaultValue="" aria-label="Supplier">
                      <option value="" disabled>
                        Add a credit: supplier…
                      </option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select form="credit-new" name="reason" required defaultValue="damaged" aria-label="Reason">
                      {MANUAL_CREDIT_REASONS.map((r) => (
                        <option key={r} value={r}>
                          {REASON[r]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input form="credit-new" name="note" required maxLength={500} placeholder="2 cases of lettuce arrived crushed" aria-label="What is it for" />
                  </td>
                  <td className="num">
                    <input form="credit-new" name="qty" type="number" inputMode="decimal" min="0" step="any" aria-label="Quantity (optional)" />
                  </td>
                  <td className="num">
                    <input form="credit-new" name="amount" type="number" inputMode="decimal" min="0.01" step="0.01" required placeholder="$" aria-label="Amount owed back" />
                  </td>
                  <td className="text text-muted">To request</td>
                  <td />
                  <td className="text">
                    <form id="credit-new" action={addCreditAction}>
                      <KeepTyped id="credit" />
                      <input type="hidden" name="locationId" value={site.locationId} />
                      <button type="submit" className={`${secondaryButtonClass} !py-1.5`}>
                        Add credit
                      </button>
                    </form>
                  </td>
                </tr>
              ) : null}
              {credits.map((c) => (
                <tr key={c.id} className={c.status === "void" || c.status === "received" ? "off" : ""}>
                  <td className="text font-medium">{c.supplierName}</td>
                  <td className="text whitespace-nowrap">{REASON[c.reason] ?? c.reason}</td>
                  <td className="text">
                    {[c.what, c.note].filter(Boolean).join(" · ") || <span className="text-muted">—</span>}
                  </td>
                  <td className="text num">{c.qty != null ? qty(c.qty) : <span className="text-muted">—</span>}</td>
                  <td className="text num font-semibold">{money(c.amount)}</td>
                  <td className="text whitespace-nowrap">{STATUS[c.status]}</td>
                  <td className="text whitespace-nowrap text-muted">{c.createdAt}</td>
                  {canEdit ? (
                    <td className="text">
                      {NEXT[c.status].length > 0 ? (
                        <form action={setCreditStatusAction} className="flex gap-3 whitespace-nowrap">
                          <input type="hidden" name="locationId" value={site.locationId} />
                          <input type="hidden" name="creditId" value={c.id} />
                          {NEXT[c.status].map((n, i) => (
                            <button key={n.status} type="submit" name="status" value={n.status} className={i === 0 ? "font-medium text-brand underline" : "text-muted underline"}>
                              {n.label}
                            </button>
                          ))}
                        </form>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </SiteShell>
  );
});
