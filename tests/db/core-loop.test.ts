import type { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  UserError,
  type CountEntry,
  approveOrder,
  cancelOrder,
  createOrder,
  getCountSheet,
  getItem,
  getOrder,
  getOrderSheet,
  getSiteSummary,
  listAreas,
  listItems,
  listOrders,
  listReceipts,
  listSuppliers,
  markOrderSent,
  packCost,
  saveArea,
  saveItem,
  saveSupplier,
  saveSupplierItem,
  submitCount,
  submitReceipt,
  suggestPacks,
} from "@/lib/data";
import { getSite, withUser, type Queryable } from "@/lib/db";
import { createTestDb, ids } from "./helpers";

// One site, start to finish: set up the catalog, count, order, receive.
// Each step runs as the role that would really do it, with the security rules on.

let db: PGlite;
let conn: Queryable;
let server: PGLiteSocketServer;
let client: Client;
const receiverA = "00000000-0000-0000-0000-00000000a004";
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);
const uuid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

let areaId: string;
let supplierId: string;
let bunsId: string;
let chickenId: string;
let bunsSupplierItemId: string;
let chickenSupplierItemId: string;

beforeAll(async () => {
  db = await createTestDb();
  await db.query(`insert into user_role (location_id, user_id, role) values ($1, $2, 'receiver')`, [ids.siteA, receiverA]);
  // Talk to the test database through the same driver the live app uses ("pg"),
  // so differences in how numbers and dates come back are caught here.
  server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await server.start();
  const [host, port] = server.getServerConn().split(":");
  client = new Client({ host, port: Number(port), user: "postgres", password: "postgres", database: "postgres", ssl: false });
  await client.connect();
  conn = client;
}, 60_000);

afterAll(async () => {
  await client?.end();
  await server?.stop();
});

describe("catalog", () => {
  it("a manager sets up storage areas; a buyer cannot", async () => {
    expect(await as(ids.managerA, (q) => saveArea(q, ids.siteA, { name: "Dry storage", sortOrder: 2, active: true }))).toBe(true);
    await expect(as(ids.buyerA, (q) => saveArea(q, ids.siteA, { name: "Nope", sortOrder: 1, active: true }))).rejects.toThrow(
      /row-level security/,
    );
    const areas = await as(ids.buyerA, (q) => listAreas(q, ids.siteA));
    expect(areas.map((a) => a.name)).toEqual(["Walk-in", "Dry storage"]);
    areaId = areas.find((a) => a.name === "Dry storage")!.id;
  });

  it("a buyer adds a supplier with order days, cutoff and minimum", async () => {
    supplierId = (await as(ids.buyerA, (q) =>
      saveSupplier(q, ids.siteA, {
        name: "Synthetic Foods",
        email: "Orders@Synthetic.test",
        orderMethod: "email",
        orderDays: [1, 3, 3, 9],
        cutoffTime: "14:00",
        minimumOrder: 150,
        codePrefixes: ["ba"],
      }),
    ))!;
    const supplier = (await as(ids.buyerA, (q) => listSuppliers(q, ids.siteA))).find((s) => s.id === supplierId)!;
    expect(supplier).toMatchObject({
      email: "orders@synthetic.test",
      orderDays: [1, 3],
      cutoffTime: "14:00",
      minimumOrder: 150,
      codePrefixes: ["BA"],
    });
  });

  it("a buyer adds items with count units, par and storage areas", async () => {
    bunsId = (await as(ids.buyerA, (q) =>
      saveItem(q, ids.siteA, {
        name: "Brioche Buns",
        costGroup: "food",
        par: 200,
        min: 80,
        units: [
          { unit: "Each", factor: 99 },
          { unit: "case", factor: 48 },
        ],
        areaIds: [areaId],
      }),
    ))!;
    chickenId = (await as(ids.buyerA, (q) =>
      saveItem(q, ids.siteA, {
        name: "Chicken Thigh",
        costGroup: "food",
        par: 60,
        isCatchWeight: true,
        requiresTemperature: true,
        units: [{ unit: "lb", factor: 1 }],
        areaIds: [areaId],
      }),
    ))!;
    const buns = await as(ids.buyerA, (q) => getItem(q, ids.siteA, bunsId));
    expect(buns?.units).toEqual([
      { unit: "each", factor: 1 },
      { unit: "case", factor: 48 },
    ]);
    expect(buns?.areaIds).toEqual([areaId]);
  });

  it("explains what is wrong with a bad item", async () => {
    const bad = (units: { unit: string; factor: number }[]) =>
      as(ids.buyerA, (q) => saveItem(q, ids.siteA, { name: "X", costGroup: "food", units, areaIds: [] }));
    await expect(bad([])).rejects.toThrow(UserError);
    await expect(bad([{ unit: "each", factor: 1 }, { unit: "EACH", factor: 2 }])).rejects.toThrow(/different name/);
    await expect(bad(Array.from({ length: 5 }, (_, i) => ({ unit: `u${i}`, factor: i + 1 })))).rejects.toThrow(/at most 4/);
  });

  it("editing an item replaces its units and areas", async () => {
    await as(ids.buyerA, (q) =>
      saveItem(q, ids.siteA, {
        id: bunsId,
        name: "Brioche Buns",
        costGroup: "food",
        par: 200,
        min: 80,
        units: [
          { unit: "each", factor: 1 },
          { unit: "case", factor: 48 },
          { unit: "dozen", factor: 12 },
        ],
        areaIds: [areaId, ids.areaA],
      }),
    );
    const buns = await as(ids.buyerA, (q) => getItem(q, ids.siteA, bunsId));
    expect(buns?.units.map((u) => u.unit)).toEqual(["each", "case", "dozen"]);
    expect(buns?.areaIds.sort()).toEqual([areaId, ids.areaA].sort());
  });

  it("a buyer records how the supplier sells each item; a price change adds to price history", async () => {
    bunsSupplierItemId = (await as(ids.buyerA, (q) =>
      saveSupplierItem(q, ids.siteA, {
        itemId: bunsId,
        supplierId,
        code: "BUN-0048",
        description: "Brioche bun 4in",
        packDescription: "48 EA",
        unitsPerPack: 48,
        pricedBy: "pack",
        price: 24,
      }),
    ))!;
    chickenSupplierItemId = (await as(ids.buyerA, (q) =>
      saveSupplierItem(q, ids.siteA, {
        itemId: chickenId,
        supplierId,
        description: "Chicken thigh boneless",
        packDescription: "40 LB",
        unitsPerPack: 40,
        pricedBy: "weight",
        price: 2.5,
      }),
    ))!;
    const save = (price: number) =>
      as(ids.buyerA, (q) =>
        saveSupplierItem(q, ids.siteA, {
          id: bunsSupplierItemId,
          itemId: bunsId,
          supplierId,
          code: "BUN-0048",
          description: "Brioche bun 4in",
          packDescription: "48 EA",
          unitsPerPack: 48,
          pricedBy: "pack",
          price,
        }),
      );
    await save(24); // unchanged: no new history row
    await save(26);
    const history = await db.query<{ price: string }>(
      `select price from price_history where supplier_item_id = $1 order by created_at`,
      [bunsSupplierItemId],
    );
    expect(history.rows.map((r) => Number(r.price))).toEqual([24, 26]);
    const stored = await db.query<{ code: string }>(`select supplier_code_normalized as code from supplier_item where id = $1`, [
      bunsSupplierItemId,
    ]);
    expect(stored.rows[0].code).toBe("BUN0048");
  });

  it("refuses a second product with the same code from the same supplier", async () => {
    await expect(
      as(ids.buyerA, (q) =>
        saveSupplierItem(q, ids.siteA, {
          itemId: chickenId,
          supplierId,
          code: "bun 0048",
          description: "Duplicate",
          unitsPerPack: 1,
          pricedBy: "pack",
        }),
      ),
    ).rejects.toThrow(/already has a product with this code/);
  });

  it("a counter cannot change the catalog", async () => {
    await expect(
      as(ids.counterA, (q) => saveItem(q, ids.siteA, { name: "Sneaky", costGroup: "food", units: [{ unit: "each", factor: 1 }], areaIds: [] })),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("counting", () => {
  it("shows the area's items with their units, largest first", async () => {
    const sheet = await as(ids.counterA, (q) => getCountSheet(q, ids.siteA, areaId));
    expect(sheet.map((i) => i.name)).toEqual(["Brioche Buns", "Chicken Thigh"]);
    expect(sheet[0].units.map((u) => u.unit)).toEqual(["case", "dozen", "each"]);
  });

  it("a counter submits a count in mixed units; sending it twice stores it once", async () => {
    const entries: CountEntry[] = [
        { itemId: bunsId, qty: { case: 2, each: 7 } },
        { itemId: chickenId, qty: { lb: 12.5 } },
        { itemId: ids.itemB, qty: { each: 99 } }, // not in this area: ignored
    ];
    const input = { areaId, userId: ids.counterA, clientId: uuid(501), entries };
    const first = await as(ids.counterA, (q) => submitCount(q, ids.siteA, input));
    const second = await as(ids.counterA, (q) => submitCount(q, ids.siteA, input));
    expect(first).toEqual({ id: first.id, lines: 2 });
    expect(second.id).toBe(first.id);

    const items = await as(ids.buyerA, (q) => listItems(q, ids.siteA));
    expect(items.find((i) => i.id === bunsId)).toMatchObject({ onHand: 103, counted: true, baseUnit: "each" });
    expect(items.find((i) => i.id === chickenId)).toMatchObject({ onHand: 12.5 });
  });

  it("refuses an empty or negative count", async () => {
    const submit = (entries: { itemId: string; qty: Record<string, number> }[], n: number) =>
      as(ids.counterA, (q) => submitCount(q, ids.siteA, { areaId, userId: ids.counterA, clientId: uuid(n), entries }));
    await expect(submit([], 502)).rejects.toThrow(/Nothing was counted/);
    await expect(submit([{ itemId: bunsId, qty: { each: -1 } }], 503)).rejects.toThrow(/cannot be negative/);
  });

  it("a receiver cannot submit counts", async () => {
    await expect(
      as(receiverA, (q) =>
        submitCount(q, ids.siteA, { areaId, userId: receiverA, clientId: uuid(504), entries: [{ itemId: bunsId, qty: { each: 1 } }] }),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("ordering", () => {
  let orderId: string;

  it("works out packs needed to get back to par", () => {
    expect(suggestPacks(200, 103, 0, 48)).toBe(3); // short 97 -> 3 cases
    expect(suggestPacks(200, 104, 0, 48)).toBe(2); // short 96 -> exactly 2
    expect(suggestPacks(200, 103, 96, 48)).toBe(1); // already 2 cases on order
    expect(suggestPacks(200, 250, 0, 48)).toBe(0);
    expect(suggestPacks(null, 0, 0, 48)).toBe(0);
    expect(packCost({ pricedBy: "weight", lastPrice: 2.5, unitsPerPack: 40 })).toBe(100);
    expect(packCost({ pricedBy: "pack", lastPrice: 26, unitsPerPack: 48 })).toBe(26);
  });

  it("the order screen shows on hand against par with a suggested amount", async () => {
    const sheet = await as(ids.buyerA, (q) => getOrderSheet(q, ids.siteA, supplierId));
    expect(sheet.find((l) => l.supplierItemId === bunsSupplierItemId)).toMatchObject({ onHand: 103, par: 200, suggested: 3 });
    expect(sheet.find((l) => l.supplierItemId === chickenSupplierItemId)).toMatchObject({ onHand: 12.5, par: 60, suggested: 2 });
  });

  it("a buyer places an order; with no approval rule it is approved at once", async () => {
    const order = await as(ids.buyerA, (q) =>
      createOrder(q, ids.siteA, {
        supplierId,
        expectedDate: "2026-12-10",
        lines: [
          { supplierItemId: bunsSupplierItemId, qty: 3 },
          { supplierItemId: chickenSupplierItemId, qty: 2 },
          { supplierItemId: ids.supplierItemA, qty: 5 }, // another supplier's product: left out
        ],
      }),
    );
    expect(order.status).toBe("approved");
    orderId = order.id;
    const detail = await as(ids.buyerA, (q) => getOrder(q, ids.siteA, orderId));
    expect(detail?.lines).toHaveLength(2);
    expect(detail?.total).toBe(3 * 26 + 2 * 2.5 * 40);
    expect(await as(ids.buyerA, (q) => markOrderSent(q, ids.siteA, orderId, "email"))).toBe(true);
  });

  it("what is on order is not suggested again", async () => {
    const sheet = await as(ids.buyerA, (q) => getOrderSheet(q, ids.siteA, supplierId));
    expect(sheet.find((l) => l.supplierItemId === bunsSupplierItemId)).toMatchObject({ onOrder: 144, suggested: 0 });
  });

  it("when the site requires approval, a buyer's order waits for a manager", async () => {
    await db.query(`update location set order_approval = 'manager' where id = $1`, [ids.siteA]);
    const order = await as(ids.buyerA, (q) =>
      createOrder(q, ids.siteA, { supplierId, lines: [{ supplierItemId: bunsSupplierItemId, qty: 1 }] }),
    );
    expect(order.status).toBe("pending_approval");
    expect(await as(ids.buyerA, (q) => markOrderSent(q, ids.siteA, order.id, "email"))).toBe(false);
    expect(await as(ids.buyerA, (q) => approveOrder(q, ids.siteA, order.id))).toBe(false);
    expect(await as(ids.managerA, (q) => approveOrder(q, ids.siteA, order.id))).toBe(true);
    expect(await as(ids.buyerA, (q) => cancelOrder(q, ids.siteA, order.id))).toBe(true);
    await db.query(`update location set order_approval = 'none' where id = $1`, [ids.siteA]);
  });

  it("a counter cannot place orders, and an empty order is refused", async () => {
    await expect(
      as(ids.counterA, (q) => createOrder(q, ids.siteA, { supplierId, lines: [{ supplierItemId: bunsSupplierItemId, qty: 1 }] })),
    ).rejects.toThrow(/row-level security/);
    await expect(as(ids.buyerA, (q) => createOrder(q, ids.siteA, { supplierId, lines: [] }))).rejects.toThrow(/at least one item/);
  });

  describe("receiving at the door", () => {
    const lineFor = async (supplierItemId: string) =>
      (await as(receiverA, (q) => getOrder(q, ids.siteA, orderId)))!.lines.find((l) => l.supplierItemId === supplierItemId)!;

    it("chicken needs its actual weight and a temperature", async () => {
      const buns = await lineFor(bunsSupplierItemId);
      const chicken = await lineFor(chickenSupplierItemId);
      const submit = (chickenLine: object) =>
        as(receiverA, (q) =>
          submitReceipt(q, ids.siteA, {
            supplierId,
            orderId,
            userId: receiverA,
            receiverName: "Sam",
            lines: [
              { supplierItemId: bunsSupplierItemId, orderLineId: buns.id, qtyReceived: 3 },
              { supplierItemId: chickenSupplierItemId, orderLineId: chicken.id, qtyReceived: 2, ...chickenLine },
            ],
          }),
        );
      await expect(submit({})).rejects.toThrow(/actual weight/);
      await expect(submit({ weightLb: 78.4 })).rejects.toThrow(/temperature/);
      await expect(
        as(receiverA, (q) => submitReceipt(q, ids.siteA, { supplierId, orderId, userId: receiverA, receiverName: " ", lines: [] })),
      ).rejects.toThrow(/name of the person/);
    });

    it("a receiver submits the delivery: stock goes up, the order closes, a refused line becomes a credit", async () => {
      const buns = await lineFor(bunsSupplierItemId);
      const chicken = await lineFor(chickenSupplierItemId);
      // A second chicken-only order to show a refusal.
      const refusedOrder = await as(ids.buyerA, (q) =>
        createOrder(q, ids.siteA, { supplierId, lines: [{ supplierItemId: bunsSupplierItemId, qty: 2 }] }),
      );

      await as(receiverA, (q) =>
        submitReceipt(q, ids.siteA, {
          supplierId,
          orderId,
          userId: receiverA,
          receiverName: "Sam",
          lines: [
            { supplierItemId: bunsSupplierItemId, orderLineId: buns.id, qtyReceived: 2, problem: "short", note: "1 case missing" },
            { supplierItemId: chickenSupplierItemId, orderLineId: chicken.id, qtyReceived: 2, weightLb: 78.4, temperatureF: 36 },
          ],
        }),
      );

      const order = await as(ids.buyerA, (q) => getOrder(q, ids.siteA, orderId));
      expect(order?.status).toBe("received");

      const items = await as(ids.buyerA, (q) => listItems(q, ids.siteA));
      // Buns: counted 103 + 2 cases received (96). The other order (2 cases) is still on its way.
      expect(items.find((i) => i.id === bunsId)).toMatchObject({ onHand: 199, onOrder: 96 });
      // Chicken: counted 12.5 lb + the actual weight received, not the nominal 80 lb.
      expect(items.find((i) => i.id === chickenId)?.onHand).toBeCloseTo(90.9);

      const alerts = await db.query<{ type: string }>(`select type::text as type from alert where location_id = $1`, [ids.siteA]);
      expect(alerts.rows).toEqual([{ type: "shortage" }]);

      const refusedLine = (await as(receiverA, (q) => getOrder(q, ids.siteA, refusedOrder.id)))!.lines[0];
      await as(receiverA, (q) =>
        submitReceipt(q, ids.siteA, {
          supplierId,
          orderId: refusedOrder.id,
          userId: receiverA,
          receiverName: "Sam",
          lines: [{ supplierItemId: bunsSupplierItemId, orderLineId: refusedLine.id, qtyReceived: 2, problem: "refused" }],
        }),
      );
      const credits = await db.query<{ reason: string; qty: string; amount: string }>(
        `select reason::text as reason, qty, amount from credit where location_id = $1`,
        [ids.siteA],
      );
      expect(credits.rows.map((c) => [c.reason, Number(c.qty), Number(c.amount)])).toEqual([["refused", 2, 52]]);
      // Refused goods never enter stock.
      const after = await as(ids.buyerA, (q) => listItems(q, ids.siteA));
      expect(after.find((i) => i.id === bunsId)).toMatchObject({ onHand: 199, onOrder: 0 });
    });

    it("an order cannot be received twice, and a submitted delivery cannot be edited", async () => {
      const buns = await lineFor(bunsSupplierItemId);
      await expect(
        as(receiverA, (q) =>
          submitReceipt(q, ids.siteA, {
            supplierId,
            orderId,
            userId: receiverA,
            receiverName: "Sam",
            lines: [{ supplierItemId: bunsSupplierItemId, orderLineId: buns.id, qtyReceived: 3 }],
          }),
        ),
      ).rejects.toThrow(/already been received/);
      await expect(db.query(`update receipt_line set qty_received = 99`)).rejects.toThrow(/already been submitted/);
      await expect(db.query(`delete from receipt`)).rejects.toThrow(/already been submitted/);
    });

    it("a delivery with no order can still be received", async () => {
      await as(receiverA, (q) =>
        submitReceipt(q, ids.siteA, {
          supplierId,
          userId: receiverA,
          receiverName: "Sam",
          lines: [{ supplierItemId: bunsSupplierItemId, qtyReceived: 1 }],
        }),
      );
      const items = await as(ids.buyerA, (q) => listItems(q, ids.siteA));
      expect(items.find((i) => i.id === bunsId)?.onHand).toBe(247);
      expect(await as(ids.buyerA, (q) => listReceipts(q, ids.siteA))).toHaveLength(3);
    });

    it("something that was not ordered can be received on an order's delivery", async () => {
      const chickenOrder = await as(ids.buyerA, (q) =>
        createOrder(q, ids.siteA, { supplierId, lines: [{ supplierItemId: chickenSupplierItemId, qty: 1 }] }),
      );
      const chicken = (await as(receiverA, (q) => getOrder(q, ids.siteA, chickenOrder.id)))!.lines[0];
      const bunsBefore = (await as(ids.buyerA, (q) => listItems(q, ids.siteA))).find((i) => i.id === bunsId)!.onHand;
      const alertsBefore = (await db.query(`select count(*)::int as n from alert where location_id = $1`, [ids.siteA])).rows[0] as { n: number };
      const receiptId = await as(receiverA, (q) =>
        submitReceipt(q, ids.siteA, {
          supplierId,
          orderId: chickenOrder.id,
          userId: receiverA,
          receiverName: "Sam",
          lines: [
            { supplierItemId: chickenSupplierItemId, orderLineId: chicken.id, qtyReceived: 1, weightLb: 40, temperatureF: 36 },
            // Buns were not on this order, but two cases came on the truck.
            { supplierItemId: bunsSupplierItemId, qtyReceived: 2 },
          ],
        }),
      );
      expect((await as(ids.buyerA, (q) => getOrder(q, ids.siteA, chickenOrder.id)))?.status).toBe("received");
      const lines = await db.query<{ ordered: string | null; received: string; line: string | null }>(
        `select qty_ordered as ordered, qty_received as received, purchase_order_line_id as line from receipt_line where receipt_id = $1 order by purchase_order_line_id nulls last`,
        [receiptId],
      );
      expect(lines.rows.map((l) => [l.ordered == null ? null : Number(l.ordered), Number(l.received), l.line != null])).toEqual([
        [1, 1, true],
        [null, 2, false],
      ]);
      // Stock goes up for the extra too (2 cases of 48), and it does not count as a shortage.
      expect((await as(ids.buyerA, (q) => listItems(q, ids.siteA))).find((i) => i.id === bunsId)!.onHand).toBe(bunsBefore + 96);
      expect(((await db.query(`select count(*)::int as n from alert where location_id = $1`, [ids.siteA])).rows[0] as { n: number }).n).toBe(alertsBefore.n);
    });

    it("a counter cannot receive deliveries", async () => {
      await expect(
        as(ids.counterA, (q) =>
          submitReceipt(q, ids.siteA, {
            supplierId,
            userId: ids.counterA,
            receiverName: "Cal",
            lines: [{ supplierItemId: bunsSupplierItemId, qtyReceived: 1 }],
          }),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it("a new count replaces the running total", async () => {
    await as(ids.counterA, (q) =>
      submitCount(q, ids.siteA, {
        areaId,
        userId: ids.counterA,
        clientId: uuid(510),
        entries: [{ itemId: bunsId, qty: { case: 4 } }],
      }),
    );
    const items = await as(ids.buyerA, (q) => listItems(q, ids.siteA));
    expect(items.find((i) => i.id === bunsId)?.onHand).toBe(192);
  });
});

describe("dashboard and access", () => {
  it("summarises the site", async () => {
    const summary = await as(ids.buyerA, (q) => getSiteSummary(q, ids.siteA));
    expect(summary).toMatchObject({ suppliers: 2, areas: 2, areasCountedToday: 1, openCredits: 1, deliveriesExpected: 0 });
    expect(summary.items).toBeGreaterThanOrEqual(3);
    expect((await as(ids.buyerA, (q) => listOrders(q, ids.siteA))).length).toBe(4);
  });

  it("tells each person their own roles at the site", async () => {
    expect((await as(receiverA, (q) => getSite(q, ids.siteA)))?.roles).toEqual(["receiver"]);
  });

  it("someone from another site sees none of it", async () => {
    expect(await as(ids.buyerB, (q) => listItems(q, ids.siteA))).toEqual([]);
    expect(await as(ids.buyerB, (q) => listOrders(q, ids.siteA))).toEqual([]);
    expect(await as(ids.buyerB, (q) => listAreas(q, ids.siteA))).toEqual([]);
    expect(await as(ids.buyerB, (q) => getOrderSheet(q, ids.siteA, supplierId))).toEqual([]);
  });
});
