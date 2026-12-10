import type { OrderDetail } from "./data";

const q = (n: number) => String(Math.round(n * 100) / 100);

/** The order written out as plain text, for the email or text message to the supplier. No prices. */
export function orderText(siteName: string, o: OrderDetail, link: string | null): string {
  const lines = o.lines.map(
    (l) => `${q(l.qty)} x ${l.description}${l.code ? ` (${l.code})` : ""}${l.packDescription ? ` - ${l.packDescription}` : ""}`,
  );
  return [
    `Order from ${siteName}`,
    o.expectedDate ? `For delivery: ${o.expectedDate}` : null,
    "",
    ...lines,
    o.notes ? `\nNote: ${o.notes}` : null,
    "",
    link ? `See and confirm this order: ${link}` : null,
    link ? "" : null,
    link ? "Please open the link and press Confirm. Thank you." : "Please confirm. Thank you.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/**
 * This app's public address for links in messages. A fixed setting wins (APP_URL, or the address
 * Railway gives the service) so a forged request header can never put someone else's address
 * into an email; the request's own host is the fallback for local try-outs.
 */
export function appOrigin(headers: Headers): string | null {
  const fixed = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (fixed && /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(fixed)) return fixed;
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  if (railway && /^[a-z0-9.-]+$/i.test(railway)) return `https://${railway}`;
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return null;
  const proto = (headers.get("x-forwarded-proto") ?? "https").split(",")[0].trim();
  return `${proto === "http" ? "http" : "https"}://${host}`;
}

export function orderLink(headers: Headers, trackingToken: string): string | null {
  const origin = appOrigin(headers);
  return origin ? `${origin}/o/${trackingToken}` : null;
}
