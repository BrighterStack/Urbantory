import Link from "next/link";
import { Empty, SiteShell, cardClass, secondaryButtonClass, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { listAlerts, raiseDueAlerts, type AlertRow } from "@/lib/invoices/data";
import { loadSite } from "@/lib/site";
import { resolveAlertAction } from "../invoices/actions";

const TITLE: Record<string, string> = {
  price_jump: "Price jump",
  below_par: "Below par",
  order_not_received: "Order not received",
  shortage: "Short delivery",
  invoice_held: "Invoice needs fixing",
  receipt_missing_invoice: "Delivery with no invoice",
  missed_count: "Missed count",
  count_gap: "Count does not match",
};

function describe(a: AlertRow): string {
  const p = a.payload;
  const str = (k: string) => (typeof p[k] === "string" || typeof p[k] === "number" ? String(p[k]) : "");
  switch (a.type) {
    case "price_jump":
      return `${str("description") || "A product"} changed by ${str("change_pct")}% on an invoice.`;
    case "shortage":
      return `${str("short_lines")} line${str("short_lines") === "1" ? " was" : "s were"} short on a delivery.`;
    case "invoice_held":
      return str("reason") || "An invoice is waiting for someone to fix it.";
    case "order_not_received":
      return `The order from ${str("supplier_name") || "a supplier"} was due ${str("due")} and has not been received.`;
    case "receipt_missing_invoice":
      return `The delivery from ${str("supplier_name") || "a supplier"} on ${str("received")} has no invoice yet.`;
    case "missed_count":
      return `${str("area_name") || "An area"} was not counted on ${str("day")}.`;
    case "below_par":
      return `${str("item_name") || "An item"}: ${str("on_hand")} on hand, minimum ${str("minimum")}.`;
    case "count_gap":
      return `${str("item_name") || "An item"}: counted ${str("counted")}, expected about ${str("expected")}.`;
    default:
      return "";
  }
}

export default sitePage(async function AlertsPage({ params, searchParams }: PageProps<"/sites/[locationId]/alerts">) {
  const { locationId } = await params;
  const { site, data: alerts } = await loadSite(locationId, async (q) => {
    await raiseDueAlerts(q, locationId);
    return listAlerts(q, locationId);
  });
  const base = `/sites/${site.locationId}`;
  const canResolve = can(site, "buyer", "manager", "admin");

  return (
    <SiteShell site={site} title="Alerts" query={await searchParams}>
      {alerts.length === 0 ? <Empty>Nothing needs attention.</Empty> : null}
      <ul className="flex flex-col gap-2">
        {alerts.map((a) => {
          const invoiceId = typeof a.payload.invoice_id === "string" ? a.payload.invoice_id : null;
          const id = (k: string) => (typeof a.payload[k] === "string" ? (a.payload[k] as string) : null);
          const link =
            a.type === "order_not_received" && id("order_id")
              ? { href: `${base}/orders/${id("order_id")}`, label: "Open order" }
              : a.type === "receipt_missing_invoice" && id("receipt_id")
                ? { href: `${base}/receive/${id("receipt_id")}`, label: "Open delivery" }
                : a.type === "missed_count" && id("area_id")
                  ? { href: `${base}/count/${id("area_id")}`, label: "Count it now" }
                  : a.type === "below_par" && id("item_id")
                    ? { href: `${base}/items/${id("item_id")}`, label: "Open item" }
                    : null;
          return (
            <li key={a.id} className={`${cardClass} flex flex-col gap-2 ${a.resolved ? "opacity-50" : ""}`}>
              <div className="flex items-start justify-between gap-3">
                <span className="flex flex-col">
                  <span className="font-medium">{TITLE[a.type] ?? a.type}</span>
                  <span className="text-sm opacity-70">{describe(a)}</span>
                </span>
                <span className="shrink-0 text-xs opacity-60">{a.createdAt}</span>
              </div>
              {!a.resolved ? (
                <div className="flex gap-2">
                  {invoiceId && canResolve ? (
                    <Link href={`${base}/invoices/${invoiceId}`} className={secondaryButtonClass}>
                      Open invoice
                    </Link>
                  ) : null}
                  {link ? (
                    <Link href={link.href} className={secondaryButtonClass}>
                      {link.label}
                    </Link>
                  ) : null}
                  {canResolve ? (
                    <form action={resolveAlertAction}>
                      <input type="hidden" name="locationId" value={site.locationId} />
                      <input type="hidden" name="alertId" value={a.id} />
                      <button type="submit" className={secondaryButtonClass}>
                        Dealt with
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </SiteShell>
  );
});
