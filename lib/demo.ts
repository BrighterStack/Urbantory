import {
  createOrder,
  getOrder,
  markOrderSent,
  saveArea,
  saveItem,
  saveSupplier,
  saveSupplierItem,
  submitCount,
  submitReceipt,
  type CostGroup,
} from "./data";
import type { Queryable } from "./db";
import { createInvoice, getInvoice, postInvoice, raiseDueAlerts } from "./invoices/data";
import type { InvoiceRead } from "./invoices/read";
import { addRecipeLine, saveRecipe, saveSalesDay } from "./recipes/data";

// Demo mode: two made-up locations filled with made-up data, so the app can be shown without
// touching (or revealing) anything real. Every name, code and price below is invented. The data
// goes in through the same functions the screens use, as the signed-in person, so the demo
// behaves exactly like the real thing: stock moves, alerts raise, invoices get checked.

type Brand = "bun" | "bao";
type Product = {
  name: string;
  group: CostGroup;
  cat: string;
  unit: string;
  par: number;
  min: number;
  area: number;
  weight?: boolean;
  cold?: boolean;
  sup: number;
  code: string;
  desc: string;
  pack: string;
  per: number;
  price: number;
  /** What is on the shelf in the demo count, in count units. */
  have: number;
};

const AREAS = ["Walk-in cooler", "Freezer", "Dry storage", "Front line"];
const SUPPLIERS = ["Maple Street Produce", "Sunrise Bakehouse", "Ironbridge Meats", "Cedar Dry Goods", "Paperline Packaging", "Brightside Beverage"];

const SHARED: Product[] = [
  { name: "Tomatoes", group: "food", cat: "Produce", unit: "lb", par: 40, min: 15, area: 0, sup: 0, code: "PR-1140", desc: "Tomato 5x6 25lb", pack: "25 LB", per: 25, price: 31.5, have: 12 },
  { name: "Yellow Onions", group: "food", cat: "Produce", unit: "lb", par: 50, min: 20, area: 2, sup: 0, code: "PR-2201", desc: "Onion yellow jumbo 50lb", pack: "50 LB", per: 50, price: 24, have: 35 },
  { name: "Chicken Thigh", group: "food", cat: "Meat", unit: "lb", par: 80, min: 40, area: 0, weight: true, cold: true, sup: 2, code: "MT-0310", desc: "Chicken thigh boneless 40lb", pack: "40 LB", per: 40, price: 2.15, have: 46 },
  { name: "Frying Oil", group: "food", cat: "Dry goods", unit: "each", par: 8, min: 3, area: 2, sup: 3, code: "DG-7735", desc: "Fry oil 35lb jug", pack: "1 EA", per: 1, price: 38.9, have: 2 },
  { name: "Kosher Salt", group: "food", cat: "Dry goods", unit: "each", par: 12, min: 4, area: 2, sup: 3, code: "DG-0003", desc: "Salt kosher 3lb box", pack: "12 x 3 LB", per: 12, price: 27.6, have: 9 },
  { name: "Cola Syrup", group: "beverage", cat: "Drinks", unit: "each", par: 4, min: 2, area: 2, sup: 5, code: "BV-5001", desc: "Cola syrup 5gal box", pack: "1 EA", per: 1, price: 92, have: 3 },
  { name: "Bottled Water", group: "beverage", cat: "Drinks", unit: "each", par: 240, min: 96, area: 2, sup: 5, code: "BV-0024", desc: "Water 16.9oz 24ct", pack: "24 EA", per: 24, price: 6.4, have: 132 },
  { name: "Napkins", group: "packaging", cat: "Paper", unit: "each", par: 12000, min: 4000, area: 2, sup: 4, code: "PK-6000", desc: "Napkin dispenser 6000ct", pack: "6000 EA", per: 6000, price: 41, have: 5200 },
  { name: "Nitrile Gloves", group: "supplies", cat: "Cleaning", unit: "each", par: 20, min: 8, area: 2, sup: 4, code: "SP-0100", desc: "Glove nitrile L 100ct box", pack: "10 EA", per: 10, price: 58, have: 14 },
];
const MENU: Record<Brand, Product[]> = {
  bun: [
    { name: "Brioche Buns", group: "food", cat: "Bakery", unit: "each", par: 480, min: 192, area: 3, sup: 1, code: "BK-0048", desc: "Brioche bun 4in sliced", pack: "48 EA", per: 48, price: 23.5, have: 150 },
    { name: "Ground Beef 80/20", group: "food", cat: "Meat", unit: "lb", par: 120, min: 60, area: 0, weight: true, cold: true, sup: 2, code: "MT-0820", desc: "Ground beef 80/20 10lb chub", pack: "40 LB", per: 40, price: 4.35, have: 72 },
    { name: "American Cheese", group: "food", cat: "Dairy", unit: "each", par: 960, min: 320, area: 0, sup: 3, code: "DG-1160", desc: "Cheese american 160 slice", pack: "4 x 160 EA", per: 640, price: 74, have: 410 },
    { name: "Pickle Chips", group: "food", cat: "Dry goods", unit: "each", par: 8, min: 3, area: 2, sup: 3, code: "DG-4410", desc: "Pickle chips 1gal", pack: "4 EA", per: 4, price: 26.8, have: 5 },
    { name: "Fries", group: "food", cat: "Frozen", unit: "lb", par: 180, min: 60, area: 1, sup: 3, code: "DG-9030", desc: "Fries 3/8 straight cut 6x5lb", pack: "6 x 5 LB", per: 30, price: 33.6, have: 48 },
    { name: "Burger Boxes", group: "packaging", cat: "Paper", unit: "each", par: 1500, min: 500, area: 2, sup: 4, code: "PK-0500", desc: "Burger clamshell kraft 500ct", pack: "500 EA", per: 500, price: 68, have: 430 },
  ],
  bao: [
    { name: "Bao Buns", group: "food", cat: "Bakery", unit: "each", par: 600, min: 240, area: 1, sup: 1, code: "BK-0060", desc: "Bao bun folded 60ct", pack: "60 EA", per: 60, price: 21, have: 180 },
    { name: "Beef Short Rib", group: "food", cat: "Meat", unit: "lb", par: 90, min: 40, area: 0, weight: true, cold: true, sup: 2, code: "MT-0540", desc: "Beef short rib boneless", pack: "30 LB", per: 30, price: 8.9, have: 52 },
    { name: "Cucumbers", group: "food", cat: "Produce", unit: "lb", par: 30, min: 10, area: 0, sup: 0, code: "PR-3320", desc: "Cucumber select 20lb", pack: "20 LB", per: 20, price: 19.5, have: 8 },
    { name: "Scallions", group: "food", cat: "Produce", unit: "each", par: 96, min: 24, area: 0, sup: 0, code: "PR-4480", desc: "Scallion iceless 48 bunch", pack: "48 EA", per: 48, price: 28, have: 60 },
    { name: "Hoisin Sauce", group: "food", cat: "Dry goods", unit: "each", par: 12, min: 4, area: 2, sup: 3, code: "DG-5512", desc: "Hoisin sauce 5lb can", pack: "6 EA", per: 6, price: 44.4, have: 7 },
    { name: "Bao Boxes", group: "packaging", cat: "Paper", unit: "each", par: 1200, min: 400, area: 2, sup: 4, code: "PK-0450", desc: "Bao box 2-count 400ct", pack: "400 EA", per: 400, price: 59, have: 300 },
  ],
};
const DISH: Record<Brand, { name: string; price: number; parts: [string, number][] }[]> = {
  bun: [
    { name: "Classic Burger", price: 13.5, parts: [["Brioche Buns", 1], ["Ground Beef 80/20", 0.33], ["American Cheese", 1], ["Tomatoes", 0.1], ["Burger Boxes", 1]] },
    { name: "Crispy Chicken Sandwich", price: 12.5, parts: [["Brioche Buns", 1], ["Chicken Thigh", 0.4], ["Tomatoes", 0.1], ["Burger Boxes", 1]] },
    { name: "Side of Fries", price: 4.5, parts: [["Fries", 0.45]] },
  ],
  bao: [
    { name: "Short Rib Bao (2)", price: 14, parts: [["Bao Buns", 2], ["Beef Short Rib", 0.3], ["Cucumbers", 0.08], ["Scallions", 0.25], ["Bao Boxes", 1]] },
    { name: "Crispy Chicken Bao (2)", price: 12, parts: [["Bao Buns", 2], ["Chicken Thigh", 0.35], ["Cucumbers", 0.08], ["Bao Boxes", 1]] },
  ],
};

export const DEMO_LOCATIONS: { name: string; brand: Brand }[] = [
  { name: "Demo Bun Kitchen", brand: "bun" },
  { name: "Demo Bao House", brand: "bao" },
];

type DemoSite = { id: string; brand: Brand; empty: boolean };

/**
 * Makes sure the demo locations exist and gives this person every role there. Runs with the
 * server's own access because people cannot create locations; it only ever touches locations
 * flagged as demo. With fresh = true the old demo locations are retired and new ones are made.
 */
export async function openDemo(server: Queryable, userId: string, fresh = false): Promise<DemoSite[]> {
  const find = async () => (await server.query(`select id, brand from location where is_demo and active order by name`)).rows as { id: string; brand: Brand }[];
  if (fresh) await server.query(`update location set active = false where is_demo and active`);
  let found = await find();
  if (found.length === 0) {
    const entity = (await server.query(`insert into entity (name) values ('Demo Restaurant Group') returning id`)).rows[0] as { id: string };
    for (const l of DEMO_LOCATIONS) {
      await server.query(`insert into location (entity_id, name, timezone, brand, is_demo) values ($1, $2, 'America/New_York', $3, true)`, [entity.id, l.name, l.brand]);
    }
    found = await find();
  }
  const out: DemoSite[] = [];
  for (const l of found) {
    await server.query(
      `insert into user_role (location_id, user_id, role)
       select $1, $2, r::public.app_role from unnest(array['counter','receiver','buyer','manager','admin']) r
       where not exists (select 1 from user_role u where u.location_id = $1 and u.user_id = $2 and u.role = r::public.app_role)`,
      [l.id, userId],
    );
    const items = (await server.query(`select count(*)::int as n from item where location_id = $1`, [l.id])).rows[0] as { n: number };
    out.push({ ...l, empty: items.n === 0 });
  }
  return out;
}

type Run = <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;

/**
 * Fills one empty demo location. "run" does one step as the signed-in person (who holds every
 * role there), so the usual security rules and checks all apply.
 */
export async function fillDemo(run: Run, locationId: string, userId: string, brand: Brand): Promise<void> {
  const days = await run(
    async (q) =>
      (
        await q.query(
          `select to_char((now() at time zone l.timezone)::date - g, 'YYYY-MM-DD') as d from location l, generate_series(0, 14) g where l.id = $1 order by g`,
          [locationId],
        )
      ).rows.map((r) => (r as { d: string }).d),
  );
  const products = [...MENU[brand], ...SHARED];

  // Storage areas, suppliers, items and what each supplier sells.
  const ids = await run(async (q) => {
    for (const [i, name] of AREAS.entries()) await saveArea(q, locationId, { name, sortOrder: i + 1, active: true });
    const areas = (await q.query(`select id, name from storage_area where location_id = $1`, [locationId])).rows as { id: string; name: string }[];
    const supplier: string[] = [];
    for (const [i, name] of SUPPLIERS.entries()) {
      supplier.push(
        (await saveSupplier(q, locationId, {
          name,
          contactName: "Demo Rep",
          email: `orders@${name.toLowerCase().replace(/[^a-z]+/g, "")}.example`,
          orderMethod: "email",
          orderDays: [1, 3, 5],
          cutoffTime: i % 2 ? "14:00" : "16:00",
          minimumOrder: i === 2 ? 250 : 100,
          active: true,
        }))!,
      );
    }
    const item = new Map<string, string>();
    const sells = new Map<string, string>();
    for (const p of products) {
      const itemId = (await saveItem(q, locationId, {
        name: p.name,
        costGroup: p.group,
        category: p.cat,
        par: p.par,
        min: p.min,
        isCatchWeight: p.weight ?? false,
        requiresTemperature: p.cold ?? false,
        reviewed: true,
        units: [{ unit: p.unit, factor: 1 }],
        areaIds: [areas.find((a) => a.name === AREAS[p.area])!.id],
      }))!;
      item.set(p.name, itemId);
      const base = { itemId, supplierId: supplier[p.sup], code: p.code, description: p.desc, packDescription: p.pack, unitsPerPack: p.per, pricedBy: p.weight ? ("weight" as const) : ("pack" as const) };
      // An older, lower price first, so the price history has something in it.
      const id = (await saveSupplierItem(q, locationId, { ...base, price: Math.round(p.price * 94) / 100 }))!;
      await saveSupplierItem(q, locationId, { ...base, id, price: p.price });
      sells.set(p.name, id);
    }
    // The same tomatoes from a second supplier, a little dearer, to show the price comparison.
    await saveSupplierItem(q, locationId, { itemId: item.get("Tomatoes")!, supplierId: supplier[3], code: "DG-1125", description: "Tomato round 25lb case", packDescription: "25 LB", unitsPerPack: 25, pricedBy: "pack", price: 34 });
    return { areas, supplier, item, sells };
  });
  const sell = (name: string) => ids.sells.get(name)!;
  const pick = (sup: number) => products.filter((p) => p.sup === sup && !p.weight);

  let n = 1000;
  const invoice = (sup: number, day: number, lines: { p: Product; packs: number; price?: number }[], extra: InvoiceRead["lines"] = []) => {
    const body: InvoiceRead["lines"] = lines.map(({ p, packs, price }) => {
      const each = price ?? p.price;
      const qty = p.weight ? packs * p.per : packs;
      return { type: "item", code: p.code, description: p.desc, pack: p.pack, qty, unit: p.weight ? "LB" : "CS", unit_price: each, line_total: Math.round(qty * each * 100) / 100 };
    });
    const all = [...body, ...extra];
    const total = Math.round(all.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
    return run((q) =>
      createInvoice(q, locationId, {
        read: { is_invoice: true, supplier_name: SUPPLIERS[sup], supplier_address: null, supplier_phone: null, invoice_number: `D-${n++}`, invoice_date: days[day], subtotal: total, tax: null, total, lines: all },
      }),
    );
  };

  // Two weeks of posted invoices, so food cost has purchases behind it.
  let foodSpend = 0;
  for (const day of [13, 10, 7, 4, 2]) {
    for (const sup of [0, 1, 2, 3]) {
      const lines = products.filter((p) => p.sup === sup && (p.group === "food" || p.group === "beverage")).map((p) => ({ p, packs: p.weight ? 2 : sup === 3 ? 1 : 3 }));
      const id = await invoice(sup, day, lines);
      foodSpend += await run(async (q) => {
        if ((await getInvoice(q, locationId, id))?.status === "ready") await postInvoice(q, locationId, id);
        const after = await getInvoice(q, locationId, id);
        return after?.status === "posted" ? (after.total ?? 0) : 0;
      });
    }
  }
  // Sales for the same two weeks, so food cost lands near 30%.
  await run(async (q) => {
    const perDay = foodSpend / 0.3 / 14;
    for (let d = 0; d < 14; d++) await saveSalesDay(q, locationId, days[d], Math.round(perDay * (0.85 + ((d * 7) % 10) / 30)));
  });

  // Today's counts: three of the four areas are done, and some items are under par.
  for (const area of ids.areas.filter((a) => a.name !== "Front line")) {
    const entries = products.filter((p) => AREAS[p.area] === area.name).map((p) => ({ itemId: ids.item.get(p.name)!, qty: { [p.unit]: p.have } }));
    if (entries.length) await run((q) => submitCount(q, locationId, { areaId: area.id, userId, clientId: crypto.randomUUID(), entries }));
  }

  // Orders: one delivered short this morning, one that should have come yesterday, one not sent yet.
  const order = (sup: number, day: string, packs: number, send: boolean) =>
    run(async (q) => {
      const o = await createOrder(q, locationId, { supplierId: ids.supplier[sup], expectedDate: day, lines: pick(sup).map((p) => ({ supplierItemId: sell(p.name), qty: packs })) });
      if (send) await markOrderSent(q, locationId, o.id, "email");
      return o.id;
    });
  const delivered = await order(0, days[0], 2, true);
  await order(4, days[1], 1, true);
  await order(5, days[0], 2, false);

  await run(async (q) => {
    const lines = (await getOrder(q, locationId, delivered))!.lines;
    await submitReceipt(q, locationId, {
      supplierId: ids.supplier[0],
      orderId: delivered,
      userId,
      receiverName: "Demo Receiver",
      lines: lines.map((l, i) => ({
        supplierItemId: l.supplierItemId,
        orderLineId: l.id,
        qtyReceived: i === 0 ? 1 : l.qty,
        problem: i === 0 ? ("short" as const) : null,
        note: i === 0 ? "One case missing from the truck" : "",
      })),
    });
  });

  // Invoices waiting: this morning's delivery billed in full (so a credit is due), and one that needs fixing.
  await invoice(0, 0, pick(0).map((p) => ({ p, packs: 2 })));
  const first = pick(3)[0];
  await invoice(3, 1, [{ p: first, packs: 2, price: Math.round(first.price * 118) / 100 }], [
    { type: "item", code: "ZZ-9001", description: "Seasonal special sauce 1gal", pack: "4 EA", qty: 1, unit: "CS", unit_price: 36, line_total: 36 },
    { type: "fee", code: null, description: "Fuel surcharge", pack: null, qty: null, unit: null, unit_price: null, line_total: 4.5 },
  ]);

  // Recipes with a menu price, so plate costs show.
  await run(async (q) => {
    for (const dish of DISH[brand]) {
      const id = (await saveRecipe(q, locationId, { name: dish.name, isSubRecipe: false, yieldQty: 1, yieldUnit: "each", menuPrice: dish.price, active: true }))!;
      for (const [name, qty] of dish.parts) {
        const p = products.find((x) => x.name === name)!;
        await addRecipeLine(q, locationId, id, { source: `item:${ids.item.get(name)!}`, qty, unit: p.unit });
      }
    }
    await raiseDueAlerts(q, locationId);
  });
}
