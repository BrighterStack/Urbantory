import { UserError } from "../data";
import { asServer, asUser, type Queryable } from "../db";
import { claimRead } from "../read-cap";
import type { ReadableType } from "../upload";
import { createInvoice } from "./data";
import { readInvoice, readerConfigured } from "./read";

// Many invoices at once. Each file is kept in invoice_upload, then read by the server two at a
// time, so the person does not have to wait or keep the page open. A restart loses nothing:
// the background round picks up whatever is left.

export const MAX_BATCH = 60;
const MAX_WAITING = 200;
const MAX_ATTEMPTS = 2;
const WORKERS = 2;

export type UploadStatus = "waiting" | "reading" | "done" | "failed";
export type UploadRow = { id: string; fileName: string; status: UploadStatus; note: string | null; invoiceId: string | null; supplierName: string | null; invoiceNumber: string | null; total: number | null };

export async function queueUpload(q: Queryable, locationId: string, file: { name: string; contentType: ReadableType; bytes: Buffer }): Promise<string> {
  const n = await q.query(`select count(*)::int as n from invoice_upload where location_id = $1 and status in ('waiting', 'reading')`, [locationId]);
  if ((n.rows[0] as { n: number }).n >= MAX_WAITING) throw new UserError("A lot of invoices are still waiting to be read. Add more when some are done.");
  const res = await q.query(`insert into invoice_upload (location_id, file_name, content_type, bytes) values ($1, $2, $3, $4) returning id`, [
    locationId,
    file.name.trim().slice(0, 200) || "invoice",
    file.contentType,
    file.bytes,
  ]);
  return (res.rows[0] as { id: string }).id;
}

/** What the Invoices page shows: everything still going, anything that failed, and what finished in the last few hours. */
export async function listUploads(q: Queryable, locationId: string): Promise<UploadRow[]> {
  const res = await q.query(
    `select u.id, u.file_name as "fileName", u.status, u.note, u.invoice_id as "invoiceId",
            coalesce(s.name, i.supplier_name_read) as "supplierName", i.invoice_number as "invoiceNumber", i.total::float8 as total
     from invoice_upload u
     left join invoice i on i.id = u.invoice_id
     left join supplier s on s.id = i.supplier_id
     where u.location_id = $1 and (u.status <> 'done' or u.finished_at > now() - interval '3 hours')
     order by case u.status when 'failed' then 0 when 'reading' then 1 when 'waiting' then 2 else 3 end, u.created_at, u.id
     limit 300`,
    [locationId],
  );
  return res.rows as UploadRow[];
}

/** Takes finished and failed files off the list. The invoices themselves stay. */
export async function clearUploads(q: Queryable, locationId: string): Promise<void> {
  await q.query(`delete from invoice_upload where location_id = $1 and status in ('done', 'failed')`, [locationId]);
}

/** Takes one file off the list. If it has not become an invoice yet, it never will. */
export async function removeUpload(q: Queryable, locationId: string, id: string): Promise<void> {
  await q.query(`delete from invoice_upload where location_id = $1 and id = $2`, [locationId, id]);
}

export type BatchTools = {
  server: <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;
  as: <T>(userId: string, fn: (q: Queryable) => Promise<T>) => Promise<T>;
  /** Null when automatic reading is not switched on. */
  read: typeof readInvoice | null;
};

type Job = { id: string; locationId: string; userId: string; name: string; contentType: ReadableType; bytes: Buffer; attempts: number; isDemo: boolean };

/** Takes the next file and turns it into an invoice. False when nothing is ready to be read. */
export async function processNextUpload(t: BatchTools): Promise<boolean> {
  const job = await t.server(async (q) => {
    const res = await q.query(
      // A file that has been "reading" for long belongs to a server that was restarted.
      `update invoice_upload u set status = 'reading', started_at = now(), attempts = u.attempts + 1, note = null
       from location l
       where l.id = u.location_id and u.id = (
         select id from invoice_upload
         where (status = 'waiting' and not_before <= now()) or (status = 'reading' and started_at < now() - interval '10 minutes')
         order by created_at, id limit 1 for update skip locked)
       returning u.id, u.location_id as "locationId", u.created_by as "userId", u.file_name as name, u.content_type as "contentType", u.bytes, u.attempts, l.is_demo as "isDemo"`,
    );
    return (res.rows[0] as Job | undefined) ?? null;
  });
  if (!job) return false;

  const wait = (why: string | null, minutes: number, attempts: number) =>
    t.server((q) =>
      q.query(`update invoice_upload set status = 'waiting', note = $2, not_before = now() + make_interval(mins => $3), attempts = $4 where id = $1 and status = 'reading'`, [job.id, why, minutes, attempts]),
    );
  const fail = (why: string) => t.server((q) => q.query(`update invoice_upload set status = 'failed', note = $2, bytes = null, finished_at = now() where id = $1 and status = 'reading'`, [job.id, why]));

  try {
    const bytes = Buffer.from(job.bytes);
    let read = null;
    if (t.read && !job.isDemo) {
      if (!(await t.as(job.userId, (q) => claimRead(q, job.locationId, "invoice")))) {
        await wait("Today's limit for automatic reading is reached. It goes on by itself later.", 60, job.attempts - 1);
        return true;
      }
      read = await t.read(bytes, job.contentType);
      if (!read && job.attempts < MAX_ATTEMPTS) {
        await wait("Could not be read. Trying once more in a few minutes.", 2, job.attempts);
        return true;
      }
      if (read && !read.is_invoice) {
        await fail("Does not look like an invoice, so it was not added.");
        return true;
      }
    }
    // The invoice and the tick here are saved together, so a file can never become two invoices.
    const store = () =>
      t.as(job.userId, async (q) => {
        const invoiceId = await createInvoice(q, job.locationId, { read, file: { name: job.name, contentType: job.contentType, bytes } });
        const res = await q.query(`update invoice_upload set status = 'done', invoice_id = $2, bytes = null, note = $3, finished_at = now() where id = $1 and status = 'reading' returning id`, [
          job.id,
          invoiceId,
          read ? null : "Could not be read by itself. Open it and type in what it says.",
        ]);
        if (res.rows.length === 0) throw new Error("upload was taken off the list");
      });
    try {
      await store();
    } catch (err) {
      // The same invoice twice in one batch, finishing at the same moment: the second try sees the first and marks a duplicate.
      if (!(err instanceof Error && err.message.includes("duplicate key"))) throw err;
      await store();
    }
  } catch (err) {
    console.error("Batch invoice failed:", err instanceof Error ? err.message : "unknown");
    if (job.attempts < MAX_ATTEMPTS) await wait("Something went wrong. Trying once more in a few minutes.", 2, job.attempts);
    else await fail("Something went wrong. Upload this one again.");
  }
  return true;
}

const shared = globalThis as unknown as { __urbantoryReaders?: number };

/** Works through everything that is waiting. Safe to call as often as needed: at most two run at once. */
export async function processUploads(): Promise<void> {
  const tools: BatchTools = { server: asServer, as: asUser, read: readerConfigured() ? readInvoice : null };
  if ((shared.__urbantoryReaders ?? 0) >= WORKERS) return;
  shared.__urbantoryReaders = (shared.__urbantoryReaders ?? 0) + 1;
  try {
    while (await processNextUpload(tools));
  } catch (err) {
    console.error("Reading uploads stopped:", err instanceof Error ? err.message : "unknown");
  } finally {
    shared.__urbantoryReaders -= 1;
  }
}

/** For the background round: forget old finished files, then carry on with anything left over. */
export async function tidyUploads(q: Queryable): Promise<void> {
  await q.query(`delete from invoice_upload where status in ('done', 'failed') and finished_at < now() - interval '7 days'`);
}
