import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeMonth,
  isWeeklyCountDay,
  importCatalog,
  comparePrices,
  findCountGaps,
  getItem,
  saveSupplier,
  getReceipt,
  getReceiptPhoto,
  submitReceipt,
  createOrder,
  getOrder,
  markOrderSent,
  openSupplierOrder,
  saveItem,
  saveSupplierItem,
  submitCount,
} from "@/lib/data";
import { getSiteSettings, listChanges, saveSiteSettings, withUser, type Queryable } from "@/lib/db";
import { listAlerts, raiseDueAlerts } from "@/lib/invoices/data";
import { createPgTestDb, ids } from "./helpers";

// Count check, month-end lock, the supplier's order link, and alert tidy-up. Synthetic data only.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
let conn: { query(text: string, params?: unknown[]): Promise<{ rows: Row[] }> } & Queryable;
let close: () => Promise<void>;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let item: string;
let supplierItem: string;

const count = (n: number, each: number) =>
  as(ids.counterA, (q) =>
    submitCount(q, ids.siteA, { areaId: ids.areaA, userId: ids.counterA, clientId: uuid(n), entries: [{ itemId: item, qty: { each } }] }),
  );
const openAlerts = async (type: string) =>
  (await conn.query(`select payload from alert where type = $1::public.alert_type and resolved_at is null order by created_at`, [type])).rows;

beforeAll(async () => {
  const pg = await createPgTestDb();
  conn = pg.conn as unknown as typeof conn;
  close = pg.close;
  item = (await as(ids.buyerA, (q) =>
    saveItem(q, ids.siteA, { name: "Gap Test Rolls", costGroup: "food", reviewed: true, units: [{ unit: "each", factor: 1 }], areaIds: [ids.areaA] }),
  ))!;
  supplierItem = (await as(ids.buyerA, (q) =>
    saveSupplierItem(q, ids.siteA, { itemId: item, supplierId: ids.supplierA, code: "GR12", description: "Rolls 12ct", unitsPerPack: 12, pricedBy: "pack", price: 6 }),
  ))!;
}, 60_000);

afterAll(async () => close?.());

describe("count check", () => {
  it("a count that fits last count + deliveries raises nothing", async () => {
    await count(1, 10);
    await conn.query(
      `with r as (insert into receipt (location_id, supplier_id, status, receiver_name)
                  values ($1, $2, 'draft', 'T') returning id, location_id)
       insert into receipt_line (location_id, receipt_id, supplier_item_id, qty_received) select location_id, id, $3, 1 from r`,
      [ids.siteA, ids.supplierA, supplierItem],
    );
    await conn.query(`update receipt set status = 'submitted', received_at = now() where receiver_name = 'T'`);
    await count(2, 20); // 10 + one pack of 12 = 22 expected
    const line = (await conn.query(`select expected_qty_base::float8 as e from stock_count_line l join stock_count c on c.id = l.stock_count_id where c.client_id = $1`, [uuid(2)])).rows[0];
    expect(line.e).toBe(22);
    expect(await openAlerts("count_gap")).toHaveLength(0);
  });

  it("a count higher than possible raises a count alert", async () => {
    await count(3, 40); // nothing delivered since the count of 20
    const alerts = await openAlerts("count_gap");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].payload).toMatchObject({ item_name: "Gap Test Rolls", counted: 40, expected: 20 });
  });
});

describe("month-end sign-off", () => {
  it("only a manager can lock, and a locked count cannot be changed", async () => {
    await expect(as(ids.counterA, (q) => closeMonth(q, ids.siteA))).rejects.toThrow(/Only a manager|Already|already/);
    expect(await as(ids.managerA, (q) => closeMonth(q, ids.siteA))).toBe(3);
    const rows = (await conn.query(`select count_type::text as t, status::text as s, locked_by from stock_count where location_id = $1`, [ids.siteA])).rows;
    expect(rows.every((r) => r.t === "month_end" && r.s === "locked" && r.locked_by === ids.managerA)).toBe(true);
    await expect(conn.query(`update stock_count_line set qty_base = 1 where location_id = $1`, [ids.siteA])).rejects.toThrow(/locked/);
    await expect(as(ids.managerA, (q) => closeMonth(q, ids.siteA))).rejects.toThrow(/already locked/);
  });
});

describe("supplier order link", () => {
  it("shows the order without prices and records the first open after it is sent", async () => {
    await conn.query(`update location set order_approval = 'none' where id = $1`, [ids.siteA]);
    const order = await as(ids.buyerA, (q) => createOrder(q, ids.siteA, { supplierId: ids.supplierA, lines: [{ supplierItemId: supplierItem, qty: 3 }] }));
    const detail = (await as(ids.buyerA, (q) => getOrder(q, ids.siteA, order.id)))!;
    expect(await openSupplierOrder(conn, uuid(999))).toBeNull();
    expect(await openSupplierOrder(conn, "not-a-token")).toBeNull();

    // Opening before it is sent (the buyer checking the link) is not counted.
    await openSupplierOrder(conn, detail.trackingToken);
    expect((await as(ids.buyerA, (q) => getOrder(q, ids.siteA, order.id)))!.openedAt).toBeNull();

    await as(ids.buyerA, (q) => markOrderSent(q, ids.siteA, order.id, "email"));
    const view = (await openSupplierOrder(conn, detail.trackingToken))!;
    expect(view.lines).toEqual([{ description: "Rolls 12ct", code: "GR12", packDescription: null, qty: 3 }]);
    expect(JSON.stringify(view)).not.toMatch(/price|total|"id"/i);
    const first = (await conn.query(`select opened_at from purchase_order where id = $1`, [order.id])).rows[0].opened_at;
    expect(first).not.toBeNull();
    await openSupplierOrder(conn, detail.trackingToken);
    expect((await conn.query(`select opened_at from purchase_order where id = $1`, [order.id])).rows[0].opened_at).toEqual(first);
  });
});

describe("invoice alerts tidy themselves", () => {
  it("one open alert per held invoice, closed when it is no longer held", async () => {
    const id = (await conn.query(`insert into invoice (location_id, source, status, hold_reason) values ($1, 'upload', 'held', 'Choose the supplier.') returning id`, [ids.siteA])).rows[0].id;
    const mine = async () => (await openAlerts("invoice_held")).filter((a) => a.payload.invoice_id === id);
    expect(await mine()).toHaveLength(1);
    await conn.query(`update invoice set hold_reason = 'Add the invoice lines.' where id = $1`, [id]);
    expect((await mine()).map((a) => a.payload.reason)).toEqual(["Add the invoice lines."]);
    await conn.query(`update invoice set status = 'rejected' where id = $1`, [id]);
    expect(await mine()).toHaveLength(0);
  });
});

describe("photos at the door", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

  it("keeps the problem photo with its line and the paperwork photo with the delivery", async () => {
    const receive = (photos: { lineKey: string | null; contentType: string; bytes: Buffer }[]) =>
      as(ids.buyerA, (q) =>
        submitReceipt(q, ids.siteA, {
          supplierId: ids.supplierA,
          userId: ids.buyerA,
          receiverName: "Sam",
          lines: [{ supplierItemId: supplierItem, qtyReceived: 2, problem: "damaged", note: "crushed box" }],
          photos,
        }),
      );
    await expect(receive([{ lineKey: null, contentType: "image/jpeg", bytes: Buffer.from("<html>not a photo</html>") }])).rejects.toThrow(/JPG or PNG/);
    await expect(receive([{ lineKey: null, contentType: "text/html", bytes: jpeg }])).rejects.toThrow(/JPG or PNG/);

    const id = await receive([
      { lineKey: supplierItem, contentType: "image/jpeg", bytes: jpeg },
      { lineKey: null, contentType: "image/jpeg", bytes: jpeg },
    ]);
    const r = (await as(ids.counterA, (q) => getReceipt(q, ids.siteA, id)))!;
    expect(r.paperworkPhotoIds).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ problem: "damaged", note: "crushed box", qtyReceived: 2 });
    expect(r.lines[0].photoIds).toHaveLength(1);

    const photo = (await as(ids.counterA, (q) => getReceiptPhoto(q, ids.siteA, r.lines[0].photoIds[0])))!;
    expect(photo.bytes.equals(jpeg)).toBe(true);
    // Someone from another site cannot see it, and nobody can alter or remove it.
    expect(await as(ids.buyerB, (q) => getReceiptPhoto(q, ids.siteA, r.lines[0].photoIds[0]))).toBeNull();
    await expect(as(ids.managerA, (q) => q.query(`delete from receipt_photo where id = $1`, [r.paperworkPhotoIds[0]]))).rejects.toThrow(/permission denied/);
    await expect(as(ids.managerA, (q) => q.query(`update receipt_photo set bytes = ''`))).rejects.toThrow(/permission denied/);
  });
});

describe("alerts that depend on the clock or on stock", () => {
  const mine = async (type: string) => (await openAlerts(type)).map((a) => a.payload);

  it("raises each one once, and closes it when the thing is fixed", async () => {
    // A late order, a 3-day-old delivery with no invoice, a gap in counting, and an item under its minimum.
    const order = await as(ids.buyerA, (q) => createOrder(q, ids.siteA, { supplierId: ids.supplierA, lines: [{ supplierItemId: supplierItem, qty: 1 }], expectedDate: "2026-01-02" }));
    await conn.query(
      `with r as (insert into receipt (location_id, supplier_id, status, receiver_name) values ($1, $2, 'draft', 'Old') returning id, location_id)
       insert into receipt_line (location_id, receipt_id, supplier_item_id, qty_received) select location_id, id, $3, 1 from r`,
      [ids.siteA, ids.supplierA, supplierItem],
    );
    await conn.query(`update receipt set status = 'submitted', received_at = now() - interval '3 days' where receiver_name = 'Old'`);
    await conn.query(`update stock_count set count_date = count_date - 3, submitted_at = submitted_at - interval '3 days' where location_id = $1`, [ids.siteA]).catch(() => {});
    await conn.query(`update item set min = 1000 where id = $1`, [item]);

    await as(ids.counterA, (q) => raiseDueAlerts(q, ids.siteA));
    await as(ids.counterA, (q) => raiseDueAlerts(q, ids.siteA)); // twice: nothing is doubled
    expect(await mine("order_not_received")).toMatchObject([{ order_id: order.id, supplier_name: "Test Bakery" }]);
    expect(await mine("receipt_missing_invoice")).toMatchObject([{ supplier_name: "Test Bakery" }]);
    expect(await mine("below_par")).toMatchObject([{ item_id: item, minimum: 1000 }]);
    const listed = await as(ids.counterA, (q) => listAlerts(q, ids.siteA));
    expect(listed.filter((a) => !a.resolved && a.type === "order_not_received")).toHaveLength(1);

    // Someone from another site gets nothing and changes nothing.
    await conn.query(`delete from alert where type = 'order_not_received'`);
    await as(ids.buyerB, (q) => raiseDueAlerts(q, ids.siteA));
    expect(await mine("order_not_received")).toHaveLength(0);
    await as(ids.buyerA, (q) => raiseDueAlerts(q, ids.siteA));
    expect(await mine("order_not_received")).toHaveLength(1);

    // Fix them: receive the order, lower the minimum.
    await as(ids.buyerA, async (q) => submitReceipt(q, ids.siteA, { supplierId: ids.supplierA, orderId: order.id, userId: ids.buyerA, receiverName: "Pat", lines: (await getOrder(q, ids.siteA, order.id))!.lines.map((l) => ({ supplierItemId: l.supplierItemId, orderLineId: l.id, qtyReceived: l.qty })) }));
    await conn.query(`update item set min = 0 where id = $1`, [item]);
    await as(ids.counterA, (q) => raiseDueAlerts(q, ids.siteA));
    expect(await mine("order_not_received")).toHaveLength(0);
    expect(await mine("below_par")).toHaveLength(0);
  });

  it("flags an area that was not counted yesterday, until it is counted", async () => {
    const dry = (await conn.query(`insert into storage_area (location_id, name) values ($1, 'Dry') returning id`, [ids.siteA])).rows[0].id;
    await conn.query(`insert into item_storage (location_id, item_id, storage_area_id) values ($1, $2, $3)`, [ids.siteA, ids.itemA, dry]);
    const addCount = (daysAgo: number) =>
      conn.query(
        `insert into stock_count (location_id, storage_area_id, count_type, status, count_date, submitted_at)
         select $1, $2, 'daily', 'submitted', (now() at time zone l.timezone)::date - $3::int, now() - make_interval(days => $3::int) from location l where l.id = $1`,
        [ids.siteA, dry, daysAgo],
      );
    await addCount(3);
    await as(ids.counterA, (q) => raiseDueAlerts(q, ids.siteA));
    await as(ids.counterA, (q) => raiseDueAlerts(q, ids.siteA));
    expect(await mine("missed_count")).toMatchObject([{ area_name: "Dry" }]);
    await addCount(0);
    await as(ids.counterA, (q) => raiseDueAlerts(q, ids.siteA));
    expect(await mine("missed_count")).toHaveLength(0);
  });
});

describe("smaller rules", () => {
  it("compares suppliers per count unit, not per case", async () => {
    const other = (await as(ids.buyerA, (q) => saveSupplier(q, ids.siteA, { name: "Second Bakery", active: true })))!;
    // 24 for $10 (0.4167 each) beats 12 for $6 (0.50 each), although the case costs more.
    await as(ids.buyerA, (q) => saveSupplierItem(q, ids.siteA, { itemId: item, supplierId: other, code: "R24", description: "Rolls 24ct", unitsPerPack: 24, pricedBy: "pack", price: 10 }));
    const detail = (await as(ids.buyerA, (q) => getItem(q, ids.siteA, item)))!;
    const prices = comparePrices(detail.supplierItems);
    expect(prices.map((p) => [p.supplierName, Math.round(p.perUnit * 100) / 100, p.cheapest])).toEqual([
      ["Second Bakery", 0.42, true],
      ["Test Bakery", 0.5, false],
    ]);
  });

  it("asks for a recount only when the amount is higher than possible", async () => {
    const last = (await conn.query(`select l.qty_base::float8 as q from stock_count_line l join stock_count c on c.id = l.stock_count_id
                                    where l.item_id = $1 order by c.submitted_at desc limit 1`, [item])).rows[0].q as number;
    const check = (each: number) => as(ids.counterA, (q) => findCountGaps(q, ids.siteA, ids.areaA, [{ itemId: item, qty: { each } }]));
    expect(await check(last)).toEqual([]);
    expect(await check(last - 5)).toEqual([]);
    const gaps = await check(last * 3 + 50);
    expect(gaps).toMatchObject([{ itemId: item, name: "Gap Test Rolls", unit: "each" }]);
    expect(await as(ids.buyerB, (q) => findCountGaps(q, ids.siteA, ids.areaA, [{ itemId: item, qty: { each: 9999 } }]))).toEqual([]);
  });

  it("site settings: only an admin can change them, and the change is in the history for managers only", async () => {
    const wanted = { orderApproval: "manager", invoicePosting: "approve_above_amount", invoiceApprovalThreshold: 500, priceJumpPct: 7.5, weeklyCountDay: null, brand: "bao", invoiceReminderDays: 3, invoiceInboxEmail: "bun-test@invoices.example.test" } as const;
    expect(await as(ids.managerA, (q) => saveSiteSettings(q, ids.siteA, wanted))).toBe(false);
    await conn.query(`insert into user_role (location_id, user_id, role) values ($1, $2, 'admin')`, [ids.siteA, ids.managerA]);
    expect(await as(ids.managerA, (q) => saveSiteSettings(q, ids.siteA, wanted))).toBe(true);
    expect(await as(ids.managerA, (q) => getSiteSettings(q, ids.siteA))).toMatchObject(wanted);

    const seen = await as(ids.managerA, (q) => listChanges(q, ids.siteA, "location"));
    expect(seen[0]).toMatchObject({ table: "location", action: "update", changedBy: ids.managerA });
    expect(seen[0].newRow?.price_jump_pct).toBe(7.5);
    expect(await as(ids.counterA, (q) => listChanges(q, ids.siteA))).toEqual([]);
    expect(await as(ids.buyerB, (q) => listChanges(q, ids.siteA))).toEqual([]);
  });
});

describe("catalog import", () => {
  const csv = [
    "Item,Cost group,Count unit,Par,Supplier,Supplier code,Supplier description,Units per pack,Price",
    "Import Pickles,food,each,10,Import Foods,PK-001,Pickle chips 1gal,4,22.00",
    "Import Pickles,food,each,10,Other Foods,77,Pickles gallon,4,25.00",
    "Import Lids,packaging,each,,,,,,",
  ].join("\n");

  it("adds items, suppliers and prices once, and a second import only updates prices", async () => {
    const { parseCatalogImport } = await import("@/lib/catalog/import");
    const first = await as(ids.buyerA, (q) => importCatalog(q, ids.siteA, parseCatalogImport(csv).rows));
    expect(first).toEqual({ itemsAdded: 2, itemsKept: 0, suppliersAdded: 2, productsAdded: 2, productsUpdated: 0 });
    const item = (await conn.query(`select reviewed, par::float8 as par from item where location_id = $1 and name = 'Import Pickles'`, [ids.siteA])).rows[0];
    expect(item).toEqual({ reviewed: false, par: 10 });

    const again = await as(ids.buyerA, (q) => importCatalog(q, ids.siteA, parseCatalogImport(csv.replace("22.00", "24.00").replace("PK-001", "pk001")).rows));
    expect(again).toEqual({ itemsAdded: 0, itemsKept: 2, suppliersAdded: 0, productsAdded: 0, productsUpdated: 2 });
    const prices = (await conn.query(
      `select ph.price::float8 as price from price_history ph join supplier_item si on si.id = ph.supplier_item_id
       where si.location_id = $1 and si.supplier_code_normalized = 'PK001' order by ph.price`, [ids.siteA])).rows.map((r: Row) => r.price);
    expect(prices).toEqual([22, 24]);
  });

  it("is refused for people who cannot change the catalog, and saves nothing", async () => {
    const { parseCatalogImport } = await import("@/lib/catalog/import");
    const rows = parseCatalogImport("Item,Cost group,Count unit\nSneaky Item,food,each\n").rows;
    await expect(as(ids.counterA, (q) => importCatalog(q, ids.siteA, rows))).rejects.toThrow();
    await expect(as(ids.buyerB, (q) => importCatalog(q, ids.siteA, rows))).rejects.toThrow();
    expect((await conn.query(`select count(*)::int as n from item where name = 'Sneaky Item'`)).rows[0].n).toBe(0);
  });
});

describe("weekly full count", () => {
  it("a count on the site's weekly day is saved as a weekly count, other days as daily", async () => {
    const today = (await conn.query(`select extract(dow from now() at time zone timezone)::int as d from location where id = $1`, [ids.siteA])).rows[0].d as number;
    const count = async () => {
      await as(ids.counterA, (q) => submitCount(q, ids.siteA, { areaId: ids.areaA, userId: ids.counterA, clientId: crypto.randomUUID(), entries: [{ itemId: item, qty: { each: 1 } }] }));
      return (await conn.query(`select count_type::text as t from stock_count where location_id = $1 order by submitted_at desc, id desc limit 1`, [ids.siteA])).rows[0].t;
    };
    await conn.query(`update location set weekly_count_dow = $2 where id = $1`, [ids.siteA, (today + 1) % 7]);
    expect(await as(ids.counterA, (q) => isWeeklyCountDay(q, ids.siteA))).toBe(false);
    expect(await count()).toBe("daily");
    await conn.query(`update location set weekly_count_dow = $2 where id = $1`, [ids.siteA, today]);
    expect(await as(ids.counterA, (q) => isWeeklyCountDay(q, ids.siteA))).toBe(true);
    expect(await count()).toBe("weekly");
    await conn.query(`update location set weekly_count_dow = null where id = $1`, [ids.siteA]);
  });
});

describe("corp view", () => {
  it("shows each person only their own locations, and money only where they buy or manage", async () => {
    const { getCorpView } = await import("@/lib/corp");
    await conn.query(`insert into alert (location_id, type) values ($1, 'shortage')`, [ids.siteA]);
    const manager = await as(ids.managerA, getCorpView);
    expect(manager.sites.map((s) => s.locationId)).toEqual([ids.siteA]);
    expect(manager.sites[0].money).not.toBeNull();
    expect(manager.totals.openAlerts).toBeGreaterThan(0);
    expect(manager.alerts.every((a) => a.locationId === ids.siteA)).toBe(true);

    const counter = await as(ids.counterA, getCorpView);
    expect(counter.sites[0].money).toBeNull();

    const other = await as(ids.buyerB, getCorpView);
    expect(other.sites.some((s) => s.locationId === ids.siteA)).toBe(false);
    expect(other.alerts.some((a) => a.locationId === ids.siteA)).toBe(false);
    expect(other.invoices.some((i) => i.locationId === ids.siteA)).toBe(false);
  });
});

describe("demo mode", () => {
  it("builds demo locations with working data, kept apart from the real ones", async () => {
    const { openDemo, fillDemo } = await import("@/lib/demo");
    const { getCorpView } = await import("@/lib/corp");
    const demo = await openDemo(conn, ids.managerA);
    expect(demo).toHaveLength(2);
    expect(demo.every((d) => d.empty)).toBe(true);
    for (const d of demo) await fillDemo((fn) => withUser(conn, ids.managerA, fn), d.id, ids.managerA, d.brand);

    const view = await as(ids.managerA, (q) => getCorpView(q, true));
    expect(view.sites.map((s) => s.name).sort()).toEqual(["Demo Bao House", "Demo Bun Kitchen"]);
    for (const s of view.sites) {
      expect(s.items).toBeGreaterThan(10);
      expect(s.areasCountedToday).toBe(3);
      expect(s.belowPar).toBeGreaterThan(0);
      expect(s.openAlerts).toBeGreaterThan(0);
      expect(s.invoicesWaiting).toBe(2);
      expect(s.money!.pct).toBeGreaterThan(20);
      expect(s.money!.pct).toBeLessThan(40);
    }
    // Real views never include demo locations, and other people cannot see them at all.
    const real = await as(ids.managerA, (q) => getCorpView(q));
    expect(real.sites.some((s) => s.name.startsWith("Demo"))).toBe(false);
    expect(real.alerts.some((a) => a.locationName.startsWith("Demo"))).toBe(false);
    expect((await as(ids.buyerB, (q) => getCorpView(q, true))).sites).toEqual([]);
    // Opening it again changes nothing; starting over retires the old ones.
    expect((await openDemo(conn, ids.managerA)).every((d) => !d.empty)).toBe(true);
    expect((await openDemo(conn, ids.managerA, true)).every((d) => d.empty)).toBe(true);
  }, 240_000);
});

describe("count units", () => {
  it("items can only use units from the location's list, which only an admin can change", async () => {
    const { listCountUnits, cleanUnits } = await import("@/lib/data");
    const item = (unit: string, id?: string) => as(ids.buyerA, (q) => saveItem(q, ids.siteA, { id, name: "Unit Test Sauce", costGroup: "food", units: [{ unit, factor: 1 }], areaIds: [] }));
    await expect(item("squeeze bottle")).rejects.toThrow(/not on this location's list/);

    const settings = (await as(ids.managerA, (q) => getSiteSettings(q, ids.siteA)))!;
    const units = cleanUnits([...settings.countUnits!, " Squeeze Bottle ", "squeeze bottle"]);
    expect(await as(ids.buyerA, (q) => saveSiteSettings(q, ids.siteA, { ...settings, countUnits: units }))).toBe(false);
    expect(await as(ids.managerA, (q) => saveSiteSettings(q, ids.siteA, { ...settings, countUnits: units }))).toBe(true);
    expect((await as(ids.buyerA, (q) => listCountUnits(q, ids.siteA))).filter((u) => u === "squeeze bottle")).toHaveLength(1);
    const id = (await item("Squeeze Bottle"))!;

    // Taking the unit off the list later does not break the item that already uses it.
    await as(ids.managerA, (q) => saveSiteSettings(q, ids.siteA, { ...settings }));
    expect(await item("squeeze bottle", id)).toBe(id);
    expect(() => cleanUnits([" "])).toThrow(/at least one/);
  });
});

describe("order plan", () => {
  it("fills by daily use where there is history, shows the price move, last order and a cheaper supplier", async () => {
    const { openDemo, fillDemo } = await import("@/lib/demo");
    const { getOrderPlan } = await import("@/lib/order-plan");
    const { listSuppliers } = await import("@/lib/data");
    const demo = await openDemo(conn, ids.managerA, true);
    const bun = demo.find((d) => d.brand === "bun")!;
    await fillDemo((fn) => withUser(conn, ids.managerA, fn), bun.id, ids.managerA, "bun");
    const produce = (await as(ids.managerA, (q) => listSuppliers(q, bun.id))).find((s) => s.name === "Maple Street Produce")!;
    expect(produce.leadDays).toBe(1);

    const plan = (await as(ids.managerA, (q) => getOrderPlan(q, bun.id, produce.id)))!;
    expect(plan.schedule.coverDays).toBeGreaterThan(plan.schedule.deliveryInDays);
    const tomatoes = plan.lines.find((l) => l.itemName === "Tomatoes")!;
    // 5 invoices x 3 cases x 25 lb over 14 days.
    expect(tomatoes.usagePerDay).toBeCloseTo((5 * 3 * 25) / 14, 3);
    expect(tomatoes.basis).toBe("usage");
    expect(tomatoes.daysLeft).not.toBeNull();
    expect(tomatoes.priceChangePct).toBeGreaterThan(0);
    expect(tomatoes.lastOrder).toMatchObject({ qty: 2 });
    expect(tomatoes.cheaper).toBeNull(); // the other supplier is dearer

    const dry = (await as(ids.managerA, (q) => listSuppliers(q, bun.id))).find((s) => s.name === "Cedar Dry Goods")!;
    const other = (await as(ids.managerA, (q) => getOrderPlan(q, bun.id, dry.id)))!.lines.find((l) => l.itemName === "Tomatoes")!;
    expect(other.cheaper).toMatchObject({ supplierName: "Maple Street Produce" });
    // Tomatoes are usually bought from the produce supplier, so the other sheet suggests none.
    expect(tomatoes.usualSupplier).toBeNull();
    expect(other).toMatchObject({ usualSupplier: "Maple Street Produce", suggested: 0 });
    // Someone from another location gets nothing.
    expect(await as(ids.buyerB, (q) => getOrderPlan(q, bun.id, produce.id))).toBeNull();
  }, 240_000);
});
