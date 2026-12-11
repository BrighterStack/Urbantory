// What an alert says, in words, from the details saved with it. Shared by the site's Alerts
// screen and the all-locations screen so both read the same.

type AlertLike = { type: string; payload: Record<string, unknown> };

/** One sentence with the facts of the alert. Empty when there is nothing more to say than its title. */
export function describeAlert(a: AlertLike): string {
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

/** The short subject of an alert (the supplier, item or area it is about), for the bold part of the row. */
export function alertSubject(a: AlertLike): string {
  const p = a.payload;
  const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
  return str("supplier_name") || str("item_name") || str("recipe_name") || str("area_name") || str("description") || "";
}
