import Link from "next/link";
import { Icon, type IconName } from "@/components/icons";
import { SiteShell, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { listAlerts, raiseDueAlerts, type AlertRow, ALERT_TITLE } from "@/lib/invoices/data";
import { loadSite } from "@/lib/site";
import { resolveAlertAction } from "../invoices/actions";

const TITLE = ALERT_TITLE;

function describe(a: AlertRow): string {
  const p = a.payload;
  const str = (k: string) => (typeof p[k] === "string" || typeof p[k] === "number" ? String(p[k]) : "");
  switch (a.type) {
    case "price_jump":
      return `${str("description") || "A product"} changed by ${str("change_pct")}% on an invoice.`;
    case "shortage":
      return `${str("short_lines")} line${str("short_lines") === "1" ? " was" : "s were"} short on a delivery.`;
    case "warm_delivery":
      return `${str("warm_lines")} cold item${str("warm_lines") === "1" ? "" : "s"} arrived above 41°F (warmest ${str("warmest_f")}°F) and ${str("warm_lines") === "1" ? "was" : "were"} accepted.`;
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
    case "margin_below_target": {
      const t = p.target_type === "amount" ? `$${Number(p.target).toFixed(2)}` : `${str("target")}%`;
      const fix = p.suggested_price != null ? ` A price of $${Number(p.suggested_price).toFixed(2)} would meet it.` : "";
      return `Costs $${Number(p.cost).toFixed(2)} and sells for $${Number(p.menu_price).toFixed(2)}: margin $${Number(p.margin).toFixed(2)} (${str("margin_pct")}%), target ${t}.${fix}`;
    }
    case "count_gap":
      return `${str("item_name") || "An item"}: counted ${str("counted")}, expected about ${str("expected")}.`;
    default:
      return "";
  }
}

// How each kind of alert is shown: which group it sits in, its icon, and how urgent it looks.
type Tone = "urgent" | "warn" | "info";
const KIND: Record<string, { group: string; icon: IconName; tone: Tone }> = {
  order_not_received: { group: "Deliveries", icon: "receive", tone: "urgent" },
  shortage: { group: "Deliveries", icon: "receive", tone: "warn" },
  warm_delivery: { group: "Deliveries", icon: "receive", tone: "urgent" },
  below_par: { group: "Stock", icon: "items", tone: "warn" },
  count_gap: { group: "Stock", icon: "count", tone: "warn" },
  missed_count: { group: "Stock", icon: "count", tone: "info" },
  invoice_held: { group: "Invoices and prices", icon: "invoices", tone: "warn" },
  receipt_missing_invoice: { group: "Invoices and prices", icon: "invoices", tone: "info" },
  price_jump: { group: "Invoices and prices", icon: "foodcost", tone: "warn" },
  margin_below_target: { group: "Invoices and prices", icon: "foodcost", tone: "warn" },
};
const GROUPS = ["Deliveries", "Stock", "Invoices and prices", "Other"];
const TONE: Record<Tone, string> = {
  urgent: "bg-red-600/12 text-red-700 dark:text-red-400",
  warn: "bg-amber-500/20 text-amber-800 dark:text-amber-300",
  info: "bg-black/5 text-muted dark:bg-white/10",
};

/** The short subject of an alert (the supplier, item or area it is about), for the bold part of the row. */
function subject(a: AlertRow): string {
  const p = a.payload;
  const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  return str("supplier_name") || str("item_name") || str("recipe_name") || str("area_name") || str("description") || "";
}

/** For "below par": how full the item is against its minimum, 0 to 100. */
function fill(a: AlertRow): number | null {
  if (a.type !== "below_par") return null;
  const have = Number(a.payload.on_hand);
  const min = Number(a.payload.minimum);
  return Number.isFinite(have) && Number.isFinite(min) && min > 0 ? Math.max(0, Math.min(100, Math.round((have / min) * 100))) : null;
}

export default sitePage(async function AlertsPage({ params, searchParams }: PageProps<"/sites/[locationId]/alerts">) {
  const { locationId } = await params;
  const { site, data: alerts } = await loadSite(locationId, async (q) => {
    await raiseDueAlerts(q, locationId);
    return listAlerts(q, locationId);
  });
  const base = `/sites/${site.locationId}`;
  const canResolve = can(site, "buyer", "manager", "admin");
  const open = alerts.filter((a) => !a.resolved);
  const done = alerts.filter((a) => a.resolved);
  const kind = (a: AlertRow) => KIND[a.type] ?? { group: "Other", icon: "alerts" as IconName, tone: "info" as Tone };
  const groups = GROUPS.map((g) => ({ name: g, list: open.filter((a) => kind(a).group === g) })).filter((g) => g.list.length > 0);
  const urgent = open.filter((a) => kind(a).tone === "urgent").length;

  const linkFor = (a: AlertRow) => {
    const id = (k: string) => (typeof a.payload[k] === "string" ? (a.payload[k] as string) : null);
    if (id("invoice_id") && canResolve) return { href: `${base}/invoices/${id("invoice_id")}`, label: "Open invoice" };
    if (a.type === "order_not_received" && id("order_id")) return { href: `${base}/orders/${id("order_id")}`, label: "Open order" };
    if (a.type === "receipt_missing_invoice" && id("receipt_id")) return { href: `${base}/receive/${id("receipt_id")}`, label: "Open delivery" };
    if (a.type === "missed_count" && id("area_id")) return { href: `${base}/count/${id("area_id")}`, label: "Count it now" };
    if (a.type === "below_par" && id("item_id")) return { href: `${base}/items/${id("item_id")}`, label: "Open item" };
    return null;
  };

  const row = (a: AlertRow) => {
    const k = kind(a);
    const link = linkFor(a);
    const who = subject(a);
    const level = fill(a);
    return (
      <li key={a.id} className={`flex items-center gap-3 px-3 py-2.5 ${a.resolved ? "opacity-55" : ""}`}>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${a.resolved ? TONE.info : TONE[k.tone]}`}>
          <Icon name={a.resolved ? "check" : k.icon} className="h-[18px] w-[18px]" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold">{who || TITLE[a.type] || a.type}</span>
            {who ? <span className="text-xs font-medium uppercase tracking-wide text-muted">{TITLE[a.type] ?? a.type}</span> : null}
          </span>
          <span className="text-sm text-muted">{describe(a)}</span>
          {level != null && !a.resolved ? (
            <span className="mt-1 h-1.5 w-full max-w-56 overflow-hidden rounded-full bg-black/10 dark:bg-white/15" aria-hidden="true">
              <span className={`block h-full rounded-full ${level < 50 ? "bg-red-500" : "bg-amber-500"}`} style={{ width: `${level}%` }} />
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1.5">
          <span className="text-xs text-muted">{a.createdAt}</span>
          {!a.resolved ? (
            <span className="flex items-center gap-1.5">
              {link ? (
                <Link href={link.href} className="inline-flex items-center gap-0.5 rounded-lg bg-brand px-2.5 py-1.5 text-[13px] font-semibold text-brand-ink hover:brightness-110">
                  {link.label}
                  <Icon name="right" className="h-3.5 w-3.5" />
                </Link>
              ) : null}
              {canResolve ? (
                <form action={resolveAlertAction}>
                  <input type="hidden" name="locationId" value={site.locationId} />
                  <input type="hidden" name="alertId" value={a.id} />
                  <button
                    type="submit"
                    title="Mark as dealt with"
                    className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-[13px] font-medium text-muted hover:border-green-600/40 hover:bg-green-600/10 hover:text-green-800 dark:hover:text-green-300"
                  >
                    <Icon name="check" className="h-3.5 w-3.5" />
                    Done
                  </button>
                </form>
              ) : null}
            </span>
          ) : null}
        </span>
      </li>
    );
  };

  return (
    <SiteShell site={site} title="Alerts" query={await searchParams}>
      {open.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-line p-8 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-green-600/12 text-green-700 dark:text-green-400">
            <Icon name="check" className="h-6 w-6" />
          </span>
          <span className="font-semibold">All clear</span>
          <span className="text-sm text-muted">Nothing needs attention right now.</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-full bg-foreground px-3 py-1 font-semibold text-background">{open.length} open</span>
          {urgent > 0 ? <span className="rounded-full bg-red-600/12 px-3 py-1 font-semibold text-red-700 dark:text-red-400">{urgent} urgent</span> : null}
          {groups.map((g) => (
            <a key={g.name} href={`#${g.name.replace(/\s+/g, "-").toLowerCase()}`} className="rounded-full border border-line bg-surface px-3 py-1 text-muted hover:text-foreground">
              {g.name} <span className="font-semibold text-foreground">{g.list.length}</span>
            </a>
          ))}
        </div>
      )}

      {groups.map((g) => (
        <section key={g.name} id={g.name.replace(/\s+/g, "-").toLowerCase()} className="flex scroll-mt-20 flex-col gap-1.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
            {g.name} · {g.list.length}
          </h2>
          <ul className="rows">{g.list.map(row)}</ul>
        </section>
      ))}

      {done.length > 0 ? (
        <details className="flex flex-col">
          <summary className="text-xs font-semibold uppercase tracking-wider text-muted hover:text-foreground">Dealt with recently · {done.length}</summary>
          <ul className="rows mt-1.5">{done.map(row)}</ul>
        </details>
      ) : null}
    </SiteShell>
  );
});
