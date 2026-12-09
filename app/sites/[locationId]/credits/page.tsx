import { KeepTyped } from "@/components/keep-typed";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage } from "@/components/ui";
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
      {credits.length === 0 ? <Empty>No credits.</Empty> : null}
      <ul className="flex flex-col gap-2">
        {credits.map((c) => (
          <li key={c.id} className={`${cardClass} flex flex-col gap-2 ${c.status === "void" || c.status === "received" ? "opacity-60" : ""}`}>
            <div className="flex items-start justify-between gap-3">
              <span className="flex flex-col">
                <span className="font-medium">{c.supplierName}</span>
                <span className="text-sm opacity-70">
                  {REASON[c.reason] ?? c.reason}
                  {c.what ? ` · ${c.what}` : ""}
                  {c.qty != null ? ` · ${qty(c.qty)}` : ""} · {c.createdAt}
                </span>
                {c.note ? <span className="text-sm">{c.note}</span> : null}
              </span>
              <span className="text-right text-sm">
                <span className="block font-semibold">{money(c.amount)}</span>
                <span className="block opacity-70">{STATUS[c.status]}</span>
              </span>
            </div>
            {canEdit && NEXT[c.status].length > 0 ? (
              <form action={setCreditStatusAction} className="flex gap-2">
                <input type="hidden" name="locationId" value={site.locationId} />
                <input type="hidden" name="creditId" value={c.id} />
                {NEXT[c.status].map((n) => (
                  <button key={n.status} type="submit" name="status" value={n.status} className={secondaryButtonClass}>
                    {n.label}
                  </button>
                ))}
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit && suppliers.length > 0 ? (
        <form action={addCreditAction} className={`${cardClass} flex flex-col gap-3`}>
        <KeepTyped id="credit" />
          <h2 className="font-semibold">Add a credit</h2>
          <input type="hidden" name="locationId" value={site.locationId} />
          <Field label="Supplier">
            <select name="supplierId" required defaultValue="" className={inputClass}>
              <option value="" disabled>
                Choose…
              </option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reason">
            <select name="reason" required defaultValue="damaged" className={inputClass}>
              {MANUAL_CREDIT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASON[r]}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex gap-2">
            <Field label="Amount owed back ($)">
              <input name="amount" type="number" inputMode="decimal" min="0.01" step="0.01" required className={inputClass} />
            </Field>
            <Field label="Quantity (optional)">
              <input name="qty" type="number" inputMode="decimal" min="0" step="any" className={inputClass} />
            </Field>
          </div>
          <Field label="What is it for?">
            <input name="note" required maxLength={500} placeholder="2 cases of lettuce arrived crushed" className={inputClass} />
          </Field>
          <button type="submit" className={buttonClass}>
            Add credit
          </button>
        </form>
      ) : null}
    </SiteShell>
  );
});
