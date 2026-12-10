import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmSupplierOrder, getOrder, markOrderSent, openSupplierOrder } from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import { bareAddress, parseReceived, takeInEmail, verifyWebhook } from "@/lib/inbound";
import { listAlerts, raiseDueAlerts } from "@/lib/invoices/data";
import { deliverAlerts, listJobs, raiseAllDueAlerts, runJob } from "@/lib/jobs";
import { SETTINGS, clearSetting, getSetting, isGroupAdmin, listSettings, saveSetting, seal, unseal } from "@/lib/settings";
import { orderText } from "@/lib/order-message";
import { getOrderSheetAll } from "@/lib/order-plan";
import { getFoodCost } from "@/lib/recipes/data";
import { createPgTestDb, ids } from "./helpers";

// Sending and confirming orders, invoices arriving by email, the overnight alert round and
// the "what moved it" figures. Synthetic data only; the mail service and BUN OS are stand-ins.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
let conn: { query(text: string, params?: unknown[]): Promise<{ rows: Row[] }> } & Queryable;
let close: () => Promise<void>;
const site = ids.siteA;
const buyer = <T>(fn: (q: Queryable) => Promise<T>) => withUser(conn, ids.buyerA, fn);
const server = <T>(fn: (q: Queryable) => Promise<T>) => fn(conn);
const PDF = Buffer.from("%PDF-1.4 made-up invoice");

beforeAll(async () => {
  const db = await createPgTestDb();
  conn = db.conn as unknown as typeof conn;
  close = db.close;
}, 60_000);
afterAll(async () => close?.());

describe("mail service calls are checked before anything is read", () => {
  const secret = `whsec_${Buffer.from("a-made-up-test-secret").toString("base64")}`;
  const sign = (id: string, ts: string, body: string) =>
    `v1,${createHmac("sha256", Buffer.from("a-made-up-test-secret")).update(`${id}.${ts}.${body}`).digest("base64")}`;
  const now = 1_800_000_000_000;
  const ts = String(now / 1000);
  const body = JSON.stringify({ type: "email.received", data: { email_id: "em_1" } });

  it("accepts a correctly signed call and refuses a changed body, a wrong secret, an old call or no signature", () => {
    const h = { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body) };
    expect(verifyWebhook(secret, h, body, now)).toBe(true);
    expect(verifyWebhook(secret, { ...h, signature: `v1,old ${h.signature}` }, body, now)).toBe(true);
    expect(verifyWebhook(secret, h, body.replace("em_1", "em_2"), now)).toBe(false);
    expect(verifyWebhook(`whsec_${Buffer.from("someone-else").toString("base64")}`, h, body, now)).toBe(false);
    expect(verifyWebhook(secret, h, body, now + 6 * 60 * 1000)).toBe(false);
    expect(verifyWebhook(secret, { ...h, signature: null }, body, now)).toBe(false);
    expect(verifyWebhook("", h, body, now)).toBe(false);
  });

  it("reads only an 'email received' call, and tidies addresses", () => {
    expect(parseReceived({ type: "email.delivered", data: { email_id: "em_1" } })).toBeNull();
    expect(parseReceived({ type: "email.received", data: { email_id: "../../etc" } })).toBeNull();
    expect(parseReceived({ type: "email.received", data: { email_id: "em_1", from: "Bakery <AR@Bakery.test>", subject: "Invoice", to: ["Bun <Inbox@Invoices.Example.test>"] } })).toEqual({
      emailId: "em_1",
      from: "Bakery <AR@Bakery.test>",
      subject: "Invoice",
      to: ["inbox@invoices.example.test"],
    });
    expect(bareAddress("  Someone <A@B.test> ")).toBe("a@b.test");
  });
});

describe("an order is sent, then confirmed by the supplier", () => {
  let orderId: string, token: string;

  it("only a sent order can be confirmed, once, and the buyer sees it", async () => {
    const po = (await conn.query(`insert into purchase_order (location_id, supplier_id, status) values ($1, $2, 'approved') returning id, tracking_token`, [site, ids.supplierA])).rows[0];
    orderId = po.id;
    token = po.tracking_token;
    await conn.query(`insert into purchase_order_line (location_id, purchase_order_id, supplier_item_id, qty_ordered, unit_price) values ($1, $2, $3, 2, 10)`, [site, orderId, ids.supplierItemA]);

    expect(await server((q) => confirmSupplierOrder(q, token))).toBe(false); // not sent yet
    expect(await server((q) => confirmSupplierOrder(q, "not-a-token"))).toBe(false);
    expect(await buyer((q) => markOrderSent(q, site, orderId, "email", "mail-123"))).toBe(true);
    expect((await server((q) => openSupplierOrder(q, token)))?.confirmed).toBe(false);

    expect(await server((q) => confirmSupplierOrder(q, token))).toBe(true);
    expect(await server((q) => confirmSupplierOrder(q, token))).toBe(false); // only once
    expect((await server((q) => openSupplierOrder(q, token)))?.confirmed).toBe(true);
    const seen = (await buyer((q) => getOrder(q, site, orderId)))!;
    expect(seen.sentVia).toBe("email");
    expect(seen.confirmedAt).toBeTruthy();
    expect((await conn.query(`select sent_message_id from purchase_order where id = $1`, [orderId])).rows[0].sent_message_id).toBe("mail-123");
  });

  it("the message to the supplier carries the link and no prices", async () => {
    const o = (await buyer((q) => getOrder(q, site, orderId)))!;
    const text = orderText("Site A", o, "https://example.test/o/abc");
    expect(text).toContain("2 x Buns 12ct");
    expect(text).toContain("https://example.test/o/abc");
    expect(text).not.toContain("$");
    expect(text).not.toContain("10");
  });
});

describe("a delivery with no invoice is chased after the site's own number of days", () => {
  it("waits 3 days when set to 3, and alerts when set to 2", async () => {
    await conn.query(`insert into receipt (location_id, supplier_id, status, received_at) values ($1, $2, 'submitted', now() - interval '60 hours')`, [site, ids.supplierA]);
    const chased = async () => (await buyer((q) => listAlerts(q, site))).filter((a) => a.type === "receipt_missing_invoice").length;

    await conn.query(`update location set invoice_reminder_days = 3 where id = $1`, [site]);
    await buyer((q) => raiseDueAlerts(q, site));
    expect(await chased()).toBe(0);

    await conn.query(`update location set invoice_reminder_days = 2 where id = $1`, [site]);
    expect(await server((q) => raiseAllDueAlerts(q))).toBeGreaterThanOrEqual(2); // the overnight round covers every site
    expect(await chased()).toBe(1);
    await expect(conn.query(`update location set invoice_reminder_days = 0 where id = $1`, [site])).rejects.toThrow();
  });
});

describe("invoices that arrive by email", () => {
  const event = { emailId: "em_100", from: "Test Bakery AR <ar@bakery.example.test>", subject: "Invoice 4411", to: ["bun-a@invoices.example.test"] };
  const fetchers = () => ({
    list: async () => [
      { id: "att_pdf", filename: "invoice-4411.pdf", contentType: "application/pdf", size: PDF.length, downloadUrl: "https://files.example.test/a" },
      { id: "att_logo", filename: "logo.png", contentType: "image/png", size: 10, downloadUrl: "https://files.example.test/b" },
      { id: "att_zip", filename: "stuff.zip", contentType: "application/zip", size: 10, downloadUrl: "https://files.example.test/c" },
      { id: "att_fake", filename: "not-really.pdf", contentType: "application/pdf", size: 10, downloadUrl: "https://files.example.test/d" },
    ],
    download: async (url: string) => (url.endsWith("/a") ? PDF : Buffer.from("MZ not a pdf")),
    read: null,
    run: server,
  });

  it("an address no site uses is ignored", async () => {
    expect(await takeInEmail(event, fetchers())).toEqual({ site: null, made: 0, skipped: 0 });
  });

  it("the PDF becomes an invoice at the site that owns the address; logos, other files and fakes are left out", async () => {
    await conn.query(`update location set invoice_inbox_email = 'bun-a@invoices.example.test' where id = $1`, [site]);
    expect(await takeInEmail(event, fetchers())).toEqual({ site, made: 1, skipped: 3 });
    const inv = (await conn.query(`select location_id, source::text as source, status::text as status, email_from, email_subject, supplier_id from invoice where inbound_key = 'em_100:att_pdf'`)).rows[0];
    // The sender is recorded but never trusted: the supplier stays empty until the invoice itself is read.
    expect(inv).toMatchObject({ location_id: site, source: "email", email_from: "ar@bakery.example.test", email_subject: "Invoice 4411", supplier_id: null });
    expect((await conn.query(`select count(*)::int as n from invoice_file f join invoice i on i.id = f.invoice_id where i.inbound_key = 'em_100:att_pdf'`)).rows[0].n).toBe(1);
  });

  it("the same email delivered twice does not make a second invoice", async () => {
    expect(await takeInEmail(event, fetchers())).toEqual({ site, made: 0, skipped: 4 });
    expect((await conn.query(`select count(*)::int as n from invoice where inbound_key like 'em_100:%'`)).rows[0].n).toBe(1);
  });

  it("two sites cannot share one inbox address", async () => {
    await expect(conn.query(`update location set invoice_inbox_email = 'BUN-A@invoices.example.test' where id = $1`, [ids.siteB])).rejects.toThrow();
  });
});

describe("alerts are handed to BUN OS once", () => {
  it("each open alert goes once; a failure is tried again next round", async () => {
    await conn.query(`insert into alert (location_id, type, payload) values ($1, 'shortage', '{"supplier_name":"Test Bakery"}')`, [site]);
    const open = (await conn.query(`select count(*)::int as n from alert where resolved_at is null and sent_to_bunos_at is null`)).rows[0].n;
    expect(open).toBeGreaterThan(0);

    expect(await server((q) => deliverAlerts(q, async () => false))).toBe(0);
    const got: string[] = [];
    expect(await server((q) => deliverAlerts(q, async (a) => (got.push(`${a.locationName}:${a.title}`), true)))).toBe(open);
    expect(got).toContain("Site A:Short delivery");
    expect(await server((q) => deliverAlerts(q, async () => true))).toBe(0);
  });
});

describe("the order sheet and food cost extras", () => {
  it("the order sheet carries each supplier's minimum for the running totals", async () => {
    await conn.query(`update supplier set minimum_order = 150 where id = $1`, [ids.supplierA]);
    const sheet = await buyer((q) => getOrderSheetAll(q, site));
    expect(sheet.suppliers[ids.supplierA]).toEqual({ name: "Test Bakery", minimum: 150 });
  });

  it("what moved it: the dollar effect of a price change, and spend by category against the period before", async () => {
    await conn.query(`update item set category = 'Bakery' where id = $1`, [ids.itemA]);
    const add = async (daysAgo: number, total: number, pct: number | null) => {
      const inv = (await conn.query(
        `insert into invoice (location_id, supplier_id, status, source, invoice_date, total, posted_at)
         values ($1, $2, 'ready', 'upload', current_date - $3::int, $4, now()) returning id`,
        [site, ids.supplierA, daysAgo, total],
      )).rows[0].id;
      await conn.query(
        `insert into invoice_line (location_id, invoice_id, line_number, line_type, line_total, supplier_item_id, price_change_pct)
         values ($1, $2, 1, 'item', $3, $4, $5)`,
        [site, inv, total, ids.supplierItemA, pct],
      );
      await withUser(conn, ids.managerA, (q) => q.query(`update invoice set status = 'posted' where id = $1`, [inv]));
    };
    await add(20, 100, null); // the period before
    await add(1, 125, 25); // this period, at a price 25% higher

    const fc = await buyer((q) => getFoodCost(q, site, 14));
    expect(fc.foodCost).toBe(125);
    expect(fc.foodCostBefore).toBe(100);
    expect(fc.priceEffect).toBe(25); // 125 now would have been 100 at the old price
    expect(fc.movers[0]).toMatchObject({ name: "Test Buns", changePct: 25, effect: 25 });
    expect(fc.categories).toEqual([{ name: "Bakery", spend: 125, before: 100, change: 25 }]);
  });
});

describe("connections: keys saved in the app", () => {
  const key = Buffer.alloc(32, 9);
  const made = "re_" + "x".repeat(20) + "9z8y";

  it("a value is locked with the app's key, bound to its name, and cannot be read with another key", () => {
    const sealed = seal("RESEND_API_KEY", made, key);
    expect(sealed.includes(Buffer.from(made))).toBe(false);
    expect(unseal("RESEND_API_KEY", sealed, key)).toBe(made);
    expect(unseal("BUNOS_API_KEY", sealed, key)).toBeNull(); // moved under another name
    expect(unseal("RESEND_API_KEY", sealed, Buffer.alloc(32, 1))).toBeNull(); // wrong key
    const bent = Buffer.from(sealed);
    bent[bent.length - 1] ^= 1;
    expect(unseal("RESEND_API_KEY", bent, key)).toBeNull(); // tampered with
  });

  it("each kind of value is checked, and a Supabase key is refused as a BUN OS key", () => {
    const check = (name: string, v: string) => SETTINGS.find((s) => s.name === name)!.check(v);
    expect(check("RESEND_API_KEY", made)).toBeNull();
    expect(check("RESEND_API_KEY", "sk_wrong")).toBeTruthy();
    expect(check("ORDERS_FROM_EMAIL", "orders@example.test")).toBeNull();
    expect(check("BUNOS_API_URL", "http://example.test/alerts")).toBeTruthy();
    expect(check("BUNOS_API_URL", "https://example.test/alerts")).toBeNull();
    expect(check("BUNOS_API_KEY", "eyJhbGciOiJIUzI1NiJ9.made-up-token-value")).toBeTruthy();
    expect(check("BUNOS_API_KEY", "sb_secret_made_up_value_0000")).toBeTruthy();
  });

  it("only an admin of every real location is a group admin", async () => {
    expect(await withUser(conn, ids.managerA, (q) => isGroupAdmin(q))).toBe(false);
    await conn.query(`insert into user_role (location_id, user_id, role) select id, $1, 'admin' from location where not is_demo on conflict do nothing`, [ids.managerA]);
    expect(await withUser(conn, ids.managerA, (q) => isGroupAdmin(q))).toBe(true);
    expect(await withUser(conn, ids.buyerA, (q) => isGroupAdmin(q))).toBe(false);
  });

  it("saved, shown only as its last 4 characters, used, then removed; signed-in people can never read the table", async () => {
    process.env.APP_SECRETS_KEY = key.toString("base64");
    try {
      expect(await saveSetting(conn, ids.managerA, "RESEND_API_KEY", "not-a-key")).toBeTruthy();
      expect(await saveSetting(conn, ids.managerA, "RESEND_API_KEY", `  ${made} `)).toBeNull();
      const row = (await conn.query(`select sealed, hint from app_setting where name = 'RESEND_API_KEY'`)).rows[0];
      expect(Buffer.from(row.sealed).includes(Buffer.from(made))).toBe(false);
      expect(row.hint).toBe("…9z8y");
      const shown = (await listSettings(conn)).find((s) => s.name === "RESEND_API_KEY")!;
      expect(shown).toMatchObject({ source: "app", shown: "…9z8y" });
      expect(JSON.stringify(await listSettings(conn))).not.toContain(made);
      expect(await getSetting("RESEND_API_KEY", conn)).toBe(made);

      // Even a group admin cannot read or change it directly; only the server can.
      await expect(withUser(conn, ids.managerA, (q) => q.query(`select * from app_setting`))).rejects.toThrow();
      await expect(withUser(conn, ids.managerA, (q) => q.query(`delete from app_setting`))).rejects.toThrow();
      await expect(withUser(conn, ids.managerA, (q) => q.query(`select * from job_run`))).rejects.toThrow();

      await clearSetting(conn, ids.managerA, "RESEND_API_KEY");
      expect(await getSetting("RESEND_API_KEY", conn)).toBeNull();
      const log = (await conn.query(`select action from app_setting_log where name = 'RESEND_API_KEY' order by id`)).rows.map((r) => r.action);
      expect(log).toEqual(["set", "cleared"]);
    } finally {
      delete process.env.APP_SECRETS_KEY;
    }
  });
});

describe("scheduled jobs are recorded", () => {
  it("each run leaves a line saying what it did, and the list shows the latest", async () => {
    expect((await listJobs(conn)).every((j) => j.lastRun === null)).toBe(true);
    const a = await runJob(conn, "alerts");
    expect(a.ok).toBe(true);
    expect(a.detail).toMatch(/^Checked \d+ locations?; \d+ new alerts?\.$/);
    const b = await runJob(conn, "bunos", ids.managerA);
    expect(b).toEqual({ ok: true, detail: "BUN OS is not connected yet, so nothing was sent." });
    const jobs = await listJobs(conn);
    expect(jobs.find((j) => j.name === "alerts")).toMatchObject({ lastOk: true, byHand: false, runsToday: 1 });
    expect(jobs.find((j) => j.name === "bunos")).toMatchObject({ lastOk: true, byHand: true });
  });
});
