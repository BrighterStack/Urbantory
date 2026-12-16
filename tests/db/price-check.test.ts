import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { withUser, type Queryable } from "@/lib/db";
import {
  answerPriceCheck,
  closePriceCheck,
  createPriceCheck,
  effectiveDays,
  getPriceCheckStatus,
  openPriceCheck,
  priceCheckText,
  sendDuePriceChecks,
  setPriceCheckDefault,
  setSupplierPriceCheckDays,
} from "@/lib/price-check";
import { createTestDb, ids } from "./helpers";

// Asking a supplier to confirm prices. Their answer comes in on a link with no sign-in, so the
// rules that matter: the answer changes nothing by itself, and only a buyer can apply it.

let db: PGlite;
let conn: Queryable;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
const price = async () => Number((await db.query<{ p: string }>(`select last_price as p from supplier_item where id = $1`, [ids.supplierItemA])).rows[0].p);

beforeAll(async () => {
  db = await createTestDb();
  conn = { query: (text, params) => db.query(text, params as never[]) };
  await db.query(`update supplier_item set last_price = 20 where id = $1`, [ids.supplierItemA]);
  await db.query(`update supplier set email = 'orders@supplier.example' where id = $1`, [ids.supplierA]);
}, 60_000);

describe("price checks", () => {
  it("emails nobody by itself until an admin turns it on", async () => {
    expect(await as(ids.buyerA, (q) => getPriceCheckStatus(q, ids.siteA, ids.supplierA))).toMatchObject({ locationDays: 0, days: 0, pricedProducts: 1, due: false });
    const sent: string[] = [];
    expect(await sendDuePriceChecks(conn, "https://app.example", async (m) => { sent.push(String(m.to)); return "id"; })).toBe(0);
    expect(sent).toEqual([]);
    await db.query(`update location set price_check_days = 30 where id = $1`, [ids.siteA]);
  });

  it("follows the location's rhythm unless the supplier says otherwise", async () => {
    expect(effectiveDays(null, 30)).toBe(30);
    expect(effectiveDays(7, 30)).toBe(7);
    expect(effectiveDays(0, 30)).toBe(0);
    const status = await as(ids.buyerA, (q) => getPriceCheckStatus(q, ids.siteA, ids.supplierA));
    expect(status).toMatchObject({ locationDays: 30, supplierDays: null, days: 30, pricedProducts: 1, due: true, last: null });

    await as(ids.buyerA, (q) => setSupplierPriceCheckDays(q, ids.siteA, ids.supplierA, 7));
    expect((await as(ids.buyerA, (q) => getPriceCheckStatus(q, ids.siteA, ids.supplierA)))?.days).toBe(7);
    await as(ids.buyerA, (q) => setSupplierPriceCheckDays(q, ids.siteA, ids.supplierA, null));
    // The location's own rhythm is an admin's to change, not a buyer's.
    await expect(as(ids.buyerA, (q) => setPriceCheckDefault(q, ids.siteA, 14))).rejects.toThrow(/Only an admin/);
  });

  it("the supplier's answer changes nothing until a buyer applies it", async () => {
    const check = await as(ids.buyerA, (q) => createPriceCheck(q, ids.siteA, ids.supplierA, ids.buyerA));
    expect(check.products).toBe(1);
    expect(priceCheckText("Site A", 1, `https://app.example/p/${check.token}`)).toContain(`/p/${check.token}`);

    const page = await openPriceCheck(conn, check.token);
    expect(page).toMatchObject({ answered: false });
    expect(page!.lines).toHaveLength(1);
    expect(page!.lines[0].currentPrice).toBe(20);

    // Nonsense prices are ignored; a line from some other check cannot be touched.
    expect(await answerPriceCheck(conn, check.token, { noChange: false, prices: { [page!.lines[0].id]: 23.5, "00000000-0000-0000-0000-00000000dead": 1 }, note: "Up from Monday" })).toBe(true);
    expect(await price()).toBe(20);
    // One answer per link.
    expect(await answerPriceCheck(conn, check.token, { noChange: true, prices: {} })).toBe(false);

    const status = await as(ids.buyerA, (q) => getPriceCheckStatus(q, ids.siteA, ids.supplierA));
    expect(status!.due).toBe(false);
    expect(status!.last).toMatchObject({ noChange: false, note: "Up from Monday", closed: false });
    expect(status!.last!.lines[0]).toMatchObject({ currentPrice: 20, newPrice: 23.5 });

    // A counter cannot see or apply it; another site's buyer cannot either.
    expect(await as(ids.counterA, (q) => getPriceCheckStatus(q, ids.siteA, ids.supplierA).then((s) => s?.last ?? null))).toBeNull();
    await expect(as(ids.counterA, (q) => closePriceCheck(q, ids.siteA, check.id, ids.counterA, true))).rejects.toThrow();
    await expect(as(ids.buyerB, (q) => closePriceCheck(q, ids.siteA, check.id, ids.buyerB, true))).rejects.toThrow();
    expect(await price()).toBe(20);

    expect(await as(ids.buyerA, (q) => closePriceCheck(q, ids.siteA, check.id, ids.buyerA, true))).toBe(1);
    expect(await price()).toBe(23.5);
    const history = await db.query<{ price: string; source: string }>(`select price, source::text as source from price_history where supplier_item_id = $1 order by created_at desc limit 1`, [ids.supplierItemA]);
    expect([Number(history.rows[0].price), history.rows[0].source]).toEqual([23.5, "manual"]);
    await expect(as(ids.buyerA, (q) => closePriceCheck(q, ids.siteA, check.id, ids.buyerA, true))).rejects.toThrow(/already been dealt with/);
  });

  it('"No changes" is one tap and leaves prices alone', async () => {
    const check = await as(ids.buyerA, (q) => createPriceCheck(q, ids.siteA, ids.supplierA, ids.buyerA));
    expect(await answerPriceCheck(conn, check.token, { noChange: true, prices: {} })).toBe(true);
    expect((await openPriceCheck(conn, check.token))!).toMatchObject({ answered: true, noChange: true });
    expect(await price()).toBe(23.5);
    expect(await openPriceCheck(conn, "00000000-0000-0000-0000-00000000beef")).toBeNull();
    expect(await openPriceCheck(conn, "not-a-token")).toBeNull();
  });

  it("the clock emails only suppliers that are due, and not again until the next round", async () => {
    const sent: { to: string; text: string }[] = [];
    const send = async (mail: { to: string; text: string }) => {
      sent.push(mail);
      return "id";
    };
    // Just asked, so not due.
    expect(await sendDuePriceChecks(conn, "https://app.example", send)).toBe(0);
    // A month later it is.
    await db.query(`update price_check set created_at = created_at - interval '31 days'`);
    expect(await sendDuePriceChecks(conn, "https://app.example", send)).toBe(1);
    expect(sent[0].to).toBe("orders@supplier.example");
    expect(sent[0].text).toMatch(/https:\/\/app\.example\/p\/[0-9a-f-]{36}/);
    expect(await sendDuePriceChecks(conn, "https://app.example", send)).toBe(0);
    // "Never" for this supplier stops it, whatever the location says.
    await db.query(`update price_check set created_at = created_at - interval '31 days'`);
    await db.query(`update supplier set price_check_days = 0 where id = $1`, [ids.supplierA]);
    expect(await sendDuePriceChecks(conn, "https://app.example", send)).toBe(0);
    expect(sent).toHaveLength(1);
  });
});
