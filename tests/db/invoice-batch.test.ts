import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withUser, type Queryable } from "@/lib/db";
import { clearUploads, listUploads, processNextUpload, queueUpload, removeUpload, type BatchTools } from "@/lib/invoices/batch";
import type { InvoiceRead } from "@/lib/invoices/read";
import { createPgTestDb, ids } from "./helpers";

// Uploading many invoices at once. The rules that matter: each file becomes exactly one invoice,
// nothing is lost when something fails, and only people who may add invoices can. Synthetic data only.

let conn: Queryable;
let close: () => Promise<void>;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
const sql = async (text: string, params: unknown[] = []) => (await conn.query(text, params)).rows as Record<string, unknown>[];

const pdf = (text: string) => ({ name: `${text}.pdf`, contentType: "application/pdf" as const, bytes: Buffer.from(`%PDF-${text}`) });
const result = (number: string, over: Partial<InvoiceRead> = {}): InvoiceRead => ({
  is_invoice: true,
  supplier_name: "Northside Test Foods Inc.",
  supplier_address: null,
  supplier_phone: null,
  invoice_number: number,
  invoice_date: "2026-12-08",
  subtotal: 10,
  tax: 0,
  total: 10,
  lines: [{ type: "item", code: null, description: "Made-up thing", pack: null, qty: 1, unit: "CS", unit_price: 10, line_total: 10 }],
  ...over,
});
/** A stand-in reader: the "invoice" says whatever follows %PDF-. */
const reader: BatchTools["read"] = async (bytes) => {
  const text = bytes.toString().slice(5);
  if (text.startsWith("broken")) return null;
  if (text.startsWith("menu")) return result("x", { is_invoice: false, lines: [] });
  return result(text.split("#")[0]);
};
const tools = (read: BatchTools["read"] = reader): BatchTools => ({ server: (fn) => fn(conn), as, read });
const drain = async (t = tools()) => {
  let n = 0;
  while (await processNextUpload(t)) n += 1;
  return n;
};
const list = () => as(ids.managerA, (q) => listUploads(q, ids.siteA));

beforeAll(async () => {
  ({ conn, close } = await createPgTestDb());
});
afterAll(() => close());
beforeEach(async () => {
  await sql(`delete from invoice_upload`);
});

describe("many invoices at once", () => {
  it("turns each file into one invoice, with its file, added by the person who uploaded it", async () => {
    for (const n of ["B-1", "B-2", "B-3"]) await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf(n)));
    expect((await list()).map((u) => u.status)).toEqual(["waiting", "waiting", "waiting"]);
    expect(await drain()).toBe(3);
    const done = await list();
    expect(done.map((u) => [u.fileName, u.status, u.invoiceNumber, u.total])).toEqual([["B-1.pdf", "done", "B-1", 10], ["B-2.pdf", "done", "B-2", 10], ["B-3.pdf", "done", "B-3", 10]]);
    const file = (await sql(`select file_name, bytes from invoice_file where invoice_id = $1`, [done[0].invoiceId]))[0];
    expect(file.file_name).toBe("B-1.pdf");
    expect(Buffer.from(file.bytes as Uint8Array).toString()).toBe("%PDF-B-1");
    // The waiting copy of the file is gone.
    expect(await sql(`select 1 from invoice_upload where bytes is not null`)).toEqual([]);
    expect(await drain()).toBe(0);
  });

  it("marks the same invoice chosen twice as a duplicate", async () => {
    await sql(`insert into supplier (location_id, name) values ($1, 'Northside Test Foods') on conflict do nothing`, [ids.siteA]);
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("D-1#a")));
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("D-1#b")));
    await drain();
    const status = await sql(`select status::text as status from invoice where invoice_number = 'D-1' order by status::text`);
    expect(status.filter((s) => s.status === "duplicate")).toHaveLength(1);
    expect(status).toHaveLength(2);
  });

  it("does not add something that is not an invoice, and says so", async () => {
    const before = (await sql(`select count(*)::int as n from invoice`))[0].n;
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("menu")));
    await drain();
    expect(await list()).toMatchObject([{ status: "failed", invoiceId: null, note: "Does not look like an invoice, so it was not added." }]);
    expect((await sql(`select count(*)::int as n from invoice`))[0].n).toBe(before);
  });

  it("tries an unreadable file once more, then keeps it to be typed in", async () => {
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("broken")));
    expect(await drain()).toBe(1);
    expect(await list()).toMatchObject([{ status: "waiting" }]);
    await sql(`update invoice_upload set not_before = now()`);
    await drain();
    const [u] = await list();
    expect(u).toMatchObject({ status: "done", note: expect.stringContaining("type in") });
    expect(await sql(`select 1 from invoice_file where invoice_id = $1`, [u.invoiceId])).toHaveLength(1);
  });

  it("waits, without using up a try, when the day's reading limit is reached", async () => {
    await sql(`insert into ai_read (location_id, kind) select $1, 'invoice' from generate_series(1, 150)`, [ids.siteA]);
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("L-1")));
    expect(await drain()).toBe(1);
    expect(await sql(`select status, attempts, bytes is not null as kept from invoice_upload`)).toEqual([{ status: "waiting", attempts: 0, kept: true }]);
    await sql(`delete from ai_read`);
    await sql(`update invoice_upload set not_before = now()`);
    await drain();
    expect(await list()).toMatchObject([{ status: "done", invoiceNumber: "L-1" }]);
  });

  it("picks up a file that was being read when the server restarted", async () => {
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("R-1")));
    await sql(`update invoice_upload set status = 'reading', attempts = 1, started_at = now()`);
    expect(await drain()).toBe(0); // still being read by someone
    await sql(`update invoice_upload set started_at = now() - interval '11 minutes'`);
    await drain();
    expect(await list()).toMatchObject([{ status: "done", invoiceNumber: "R-1" }]);
  });

  it("makes no invoice for a file taken off the list while it was being read", async () => {
    const id = await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("X-1")));
    await drain(
      tools(async (bytes, type) => {
        await as(ids.buyerA, (q) => removeUpload(q, ids.siteA, id));
        return reader!(bytes, type);
      }),
    );
    expect(await sql(`select 1 from invoice where invoice_number = 'X-1'`)).toEqual([]);
  });

  it("keeps the files without reading when automatic reading is off", async () => {
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("off")));
    await drain(tools(null));
    expect(await list()).toMatchObject([{ status: "done", invoiceNumber: null }]);
  });

  it("is only for people who may add invoices, at their own location", async () => {
    await expect(as(ids.counterA, (q) => queueUpload(q, ids.siteA, pdf("no")))).rejects.toThrow();
    await expect(as(ids.buyerB, (q) => queueUpload(q, ids.siteA, pdf("no")))).rejects.toThrow();
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("S-1")));
    expect(await as(ids.counterA, (q) => listUploads(q, ids.siteA))).toEqual([]);
    expect(await as(ids.buyerB, (q) => listUploads(q, ids.siteA))).toEqual([]);
    // Someone whose role was taken away before the file was read: no invoice is made in their name.
    const roles = await sql(`delete from user_role where user_id = $1 returning location_id, role::text as role`, [ids.buyerA]);
    await drain();
    await sql(`update invoice_upload set not_before = now()`);
    await drain();
    expect(await list()).toMatchObject([{ status: "failed", invoiceId: null }]);
    expect(await sql(`select 1 from invoice where invoice_number = 'S-1'`)).toEqual([]);
    for (const r of roles) await sql(`insert into user_role (location_id, user_id, role) values ($1, $2, $3::public.app_role)`, [r.location_id, ids.buyerA, r.role]);
  });

  it("clears finished files but leaves waiting ones and the invoices", async () => {
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("C-1")));
    await drain();
    await as(ids.buyerA, (q) => queueUpload(q, ids.siteA, pdf("C-2")));
    await as(ids.buyerA, (q) => clearUploads(q, ids.siteA));
    expect((await list()).map((u) => u.fileName)).toEqual(["C-2.pdf"]);
    expect(await sql(`select 1 from invoice where invoice_number = 'C-1'`)).toHaveLength(1);
  });
});
