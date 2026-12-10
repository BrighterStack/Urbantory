import { createHmac, timingSafeEqual } from "node:crypto";
import { asServer, type Queryable } from "./db";
import { createInvoice } from "./invoices/data";
import { readInvoice, readerConfigured } from "./invoices/read";
import { claimRead } from "./read-cap";
import { getSetting } from "./settings";
import { MAX_READABLE_BYTES, readableType } from "./upload";

// Invoices that arrive by email. Suppliers email a site's invoice address; the mail service
// (Resend) tells this app, which fetches the attachments and reads them like an upload.
// Nothing in an email is trusted: the supplier is worked out from the invoice itself, never
// from the sender, and only PDFs and photos that pass the same checks as an upload are kept.

export async function inboundConfigured(): Promise<boolean> {
  return !!(await getSetting("RESEND_WEBHOOK_SECRET")) && !!(await getSetting("RESEND_API_KEY"));
}

/**
 * Is this request really from the mail service? Resend signs each call (Svix scheme):
 * HMAC-SHA256 over "id.timestamp.body" with the webhook's secret, and a timestamp that must be
 * recent so an old call cannot be replayed.
 */
export function verifyWebhook(
  secret: string,
  h: { id: string | null; timestamp: string | null; signature: string | null },
  rawBody: string,
  nowMs = Date.now(),
): boolean {
  if (!secret || !h.id || !h.timestamp || !h.signature) return false;
  const seconds = Number(h.timestamp);
  if (!Number.isFinite(seconds) || Math.abs(nowMs / 1000 - seconds) > 300) return false;
  let key: Buffer;
  try {
    key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  } catch {
    return false;
  }
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${h.id}.${h.timestamp}.${rawBody}`).digest();
  // The header can carry several signatures ("v1,abc v1,def") while a secret is being rotated.
  return h.signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** "Name <a@b.com>" -> "a@b.com", lower case. */
export function bareAddress(value: string): string {
  const m = /<([^<>]+)>/.exec(value);
  return (m ? m[1] : value).trim().toLowerCase();
}

export type ReceivedEvent = {
  emailId: string;
  from: string;
  subject: string;
  to: string[];
};

/** Picks the fields this app uses out of the mail service's "email received" call. Null if it is something else. */
export function parseReceived(body: unknown): ReceivedEvent | null {
  if (!body || typeof body !== "object") return null;
  const e = body as { type?: unknown; data?: Record<string, unknown> };
  if (e.type !== "email.received" || !e.data || typeof e.data !== "object") return null;
  const d = e.data;
  if (typeof d.email_id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(d.email_id)) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    emailId: d.email_id,
    from: typeof d.from === "string" ? d.from.slice(0, 300) : "",
    subject: typeof d.subject === "string" ? d.subject.slice(0, 300) : "",
    to: [...list(d.received_for), ...list(d.to), ...list(d.cc), ...list(d.bcc)].map(bareAddress),
  };
}

export async function siteForInbox(q: Queryable, addresses: string[]): Promise<{ id: string; isDemo: boolean } | null> {
  if (addresses.length === 0) return null;
  const res = await q.query(
    `select id, is_demo as "isDemo" from location
     where active and invoice_inbox_email is not null and lower(invoice_inbox_email) = any($1::text[]) limit 1`,
    [addresses],
  );
  return (res.rows[0] as { id: string; isDemo: boolean } | undefined) ?? null;
}

type Attachment = { id: string; filename: string; contentType: string; size: number; downloadUrl: string };

async function listAttachments(emailId: string): Promise<Attachment[]> {
  const res = await fetch(`https://api.resend.com/emails/receiving/${emailId}/attachments?limit=20`, {
    headers: { Authorization: `Bearer ${await getSetting("RESEND_API_KEY")}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`attachment list failed (${res.status})`);
  const body = (await res.json()) as { data?: unknown };
  const out: Attachment[] = [];
  for (const a of Array.isArray(body.data) ? body.data : []) {
    const x = a as Record<string, unknown>;
    if (typeof x.id !== "string" || typeof x.download_url !== "string") continue;
    out.push({
      id: x.id,
      filename: typeof x.filename === "string" ? x.filename : "invoice",
      contentType: typeof x.content_type === "string" ? x.content_type.toLowerCase() : "",
      size: typeof x.size === "number" ? x.size : 0,
      downloadUrl: x.download_url,
    });
  }
  return out;
}

/** What happened to one email, for the log and the tests. */
export type InboundResult = { site: string | null; made: number; skipped: number };

/**
 * Takes in one received email: finds the site by the address it was sent to, then turns each
 * PDF or photo attachment into an invoice in that site's review queue. Safe to run twice for
 * the same email (the mail service retries): an attachment already taken in is skipped.
 * `fetchers` exists so tests can stand in for the mail service and the reader.
 */
export async function takeInEmail(
  event: ReceivedEvent,
  fetchers: {
    list: (emailId: string) => Promise<Attachment[]>;
    download: (url: string) => Promise<Buffer | null>;
    read: typeof readInvoice | null;
    run: <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;
  } = { list: listAttachments, download: downloadAttachment, read: readerConfigured() ? readInvoice : null, run: asServer },
): Promise<InboundResult> {
  const site = await fetchers.run((q) => siteForInbox(q, event.to));
  if (!site) return { site: null, made: 0, skipped: 0 };
  let made = 0;
  let skipped = 0;
  // A sane ceiling, so one strange email cannot flood the queue or the reader.
  const attachments = (await fetchers.list(event.emailId)).slice(0, 10);
  for (const a of attachments) {
    const key = `${event.emailId}:${a.id}`;
    const isPdf = a.contentType === "application/pdf" || a.filename.toLowerCase().endsWith(".pdf");
    const isPhoto = a.contentType.startsWith("image/");
    if ((!isPdf && !isPhoto) || a.size > MAX_READABLE_BYTES) {
      skipped += 1;
      continue;
    }
    const seen = await fetchers.run(async (q) => (await q.query(`select 1 from invoice where inbound_key = $1`, [key])).rows.length > 0);
    if (seen) {
      skipped += 1;
      continue;
    }
    const bytes = await fetchers.download(a.downloadUrl);
    if (!bytes || bytes.length === 0 || bytes.length > MAX_READABLE_BYTES) {
      skipped += 1;
      continue;
    }
    // Checked by the file's first bytes, exactly like an upload.
    const type = readableType(isPdf ? "application/pdf" : a.contentType, bytes);
    if (!type) {
      skipped += 1;
      continue;
    }
    let read = null;
    if (fetchers.read && !site.isDemo) {
      const allowed = await fetchers.run((q) => claimRead(q, site.id, "invoice"));
      if (allowed) read = await fetchers.read(bytes, type).catch(() => null);
    }
    // Logos and signature pictures ride along in emails. A photo is only kept when the reader
    // says it is an invoice; a PDF is kept unless the reader says it is not one.
    if ((read && !read.is_invoice) || (!read && isPhoto)) {
      skipped += 1;
      continue;
    }
    try {
      await fetchers.run((q) =>
        createInvoice(q, site.id, {
          read,
          file: { name: a.filename, contentType: type, bytes },
          email: { key, from: bareAddress(event.from).slice(0, 254), subject: event.subject },
        }),
      );
      made += 1;
    } catch (err) {
      // Two deliveries of the same email racing each other: the second one loses, which is right.
      if (err instanceof Error && err.message.includes("invoice_inbound_key_idx")) skipped += 1;
      else throw err;
    }
  }
  return { site: site.id, made, skipped };
}

/** Attachments are fetched only from the mail service's own secure download addresses. */
async function downloadAttachment(url: string): Promise<Buffer | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const res = await fetch(parsed, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  if (!res.ok) return null;
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_READABLE_BYTES) return null;
  return Buffer.from(await res.arrayBuffer());
}
