import { randomUUID } from "node:crypto";
import { parseCatalogImport } from "@/lib/catalog/import";
import {
  approveOrder,
  cancelOrder,
  confirmSupplierOrder,
  createOrder,
  findCountGaps,
  getCountSheet,
  getItem,
  getOrder,
  getOrderSheet,
  getOrderWarnings,
  importCatalog,
  listItemsPage,
  listOrders,
  listSuppliers,
  markOrderSent,
  openSupplierOrder,
  saveArea,
  saveItem,
  saveSupplier,
  saveSupplierItem,
  saveWalkOrder,
  submitCount,
  submitReceipt,
  updateOrderLines,
  type CountEntry,
  type ItemInput,
  type OrderDetail,
  type ReceiveLineInput,
  type SupplierInput,
  type SupplierItemInput,
} from "@/lib/data";
import { getSite, getSiteSettings, listChanges, saveSiteSettings, type Queryable } from "@/lib/db";
import { takeInEmail } from "@/lib/inbound";
import {
  addCredit,
  addProductFromLine,
  countInvoices,
  createInvoice,
  getInvoice,
  keepPossibleDuplicate,
  listCredits,
  listInvoices,
  postInvoice,
  raiseDueAlerts,
  rejectInvoice,
  resolveAlert,
  saveInvoiceHeader,
  saveInvoiceLine,
  setCreditStatus,
} from "@/lib/invoices/data";
import type { InvoiceRead } from "@/lib/invoices/read";
import { createOrdersFromSheet, getOrderPlan, getOrderSheetAll } from "@/lib/order-plan";
import { addRecipeLine, getFoodCost, listRecipes, saveRecipe, saveSalesDay } from "@/lib/recipes/data";

// Every scenario of the core loop (order, receive, invoice, count, know), walked through the
// app's own functions as the person who would really do it, with the security rules on.
// It works on whatever catalog is already in the database: where it needs something special it
// adds its own records, all named "Scenario ..." (invoice numbers start "SCN-"), and leaves them
// in place so they can be looked at in the app afterwards. Nothing here knows a real supplier
// or item name.

export type ScenarioCtx = {
  /** Superuser connection (bypasses row security). Use only for setup/inspection, never for the action under test. */
  q: Queryable;
  siteId: string;
  /** A user that holds every role at the site. */
  adminId: string;
  /** Run as a signed-in person, with row security: withUser(q, userId, fn). */
  asUser: <T>(userId: string, fn: (q: Queryable) => Promise<T>) => Promise<T>;
};
export type ScenarioResult = { group: string; name: string; ok: boolean; detail: string };

type InvoiceLineRead = InvoiceRead["lines"][number];
type Bill = Partial<InvoiceLineRead> & { description: string; line_total: number };
type Product = { id: string; itemId: string; supplierId: string; unitsPerPack: number };
type InvoiceLineState = {
  id: string;
  type: string;
  code: string | null;
  description: string | null;
  supplierItemId: string | null;
  converted: number | null;
  review: boolean;
  reason: string | null;
  flagged: boolean;
  pct: number | null;
  threeWay: string | null;
  creditQty: number | null;
  creditAmount: number | null;
};

const firstLine = (err: unknown) => String(err instanceof Error ? err.message : err).split("\n")[0].slice(0, 300);
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const near = (a: number, b: number, tolerance = 0.005) => Math.abs(a - b) <= tolerance;
const round2 = (n: number) => Math.round(n * 100) / 100;

function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function need<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Error(`${what} is missing because an earlier step did not finish.`);
  return value;
}
/** Runs a shared step once; every scenario that depends on it gets the same result (or the same failure). */
function once<T>(what: string, fn: () => Promise<T>): () => Promise<T> {
  let run: Promise<T> | undefined;
  return () =>
    (run ??= fn().catch((err) => {
      throw new Error(`${what} did not work: ${firstLine(err)}`);
    }));
}

export async function runScenarios(ctx: ScenarioCtx): Promise<ScenarioResult[]> {
  const { q, siteId, adminId } = ctx;
  const as = ctx.asUser;
  const results: ScenarioResult[] = [];

  const sql = async <T>(text: string, params: unknown[] = []) => (await q.query(text, params)).rows as T[];
  const one = async <T>(text: string, params: unknown[] = []) => (await sql<T>(text, params))[0] as T | undefined;
  const check = async (group: string, name: string, fn: () => Promise<string>) => {
    const started = Date.now();
    try {
      results.push({ group, name, ok: true, detail: await fn() });
    } catch (err) {
      results.push({ group, name, ok: false, detail: firstLine(err) });
    }
    // SCENARIO_TIMING=1 prints how long each check took, slowest ones are the ones to look at.
    if (process.env.SCENARIO_TIMING) console.log(`${String(Date.now() - started).padStart(7)}ms [${group}] ${name}`);
  };
  /** What the app said when it refused, or null if it did not refuse. */
  const refusal = async (fn: () => Promise<unknown>): Promise<string | null> => {
    try {
      await fn();
      return null;
    } catch (err) {
      return firstLine(err) || "refused";
    }
  };

  // ---- the site as it was, put back at the end ------------------------------------------
  const original = await one<{
    approval: string;
    posting: string;
    threshold: number | null;
    jump: number | null;
    inbox: string | null;
    reminderDays: number;
    today: string;
    siteToday: string;
    dow: number;
  }>(
    `select order_approval::text as approval, invoice_posting::text as posting, invoice_approval_threshold::float8 as threshold,
            price_jump_pct::float8 as jump, invoice_inbox_email as inbox, invoice_reminder_days::int as "reminderDays",
            to_char(current_date, 'YYYY-MM-DD') as today, to_char((now() at time zone timezone)::date, 'YYYY-MM-DD') as "siteToday",
            extract(dow from now() at time zone timezone)::int as dow
     from location where id = $1`,
    [siteId],
  );
  if (!original) return [{ group: "Setup", name: "The site can be found", ok: false, detail: "No location with that id was found, so nothing could be tested." }];
  const today = original.today;
  let salesBefore: { date: string; sales: number } | null = null;

  const approval = (mode: "none" | "manager") => q.query(`update location set order_approval = $2::public.order_approval_mode where id = $1`, [siteId, mode]);
  const posting = (mode: "auto_post_clean" | "approve_all" | "approve_above_amount", threshold: number | null = null) =>
    q.query(`update location set invoice_posting = $2::public.invoice_posting_mode, invoice_approval_threshold = $3 where id = $1`, [siteId, mode, mode === "approve_above_amount" ? threshold : null]);
  const restore = async () => {
    await q.query(`rollback`).catch(() => {});
    await q.query(`set session_replication_role = origin`).catch(() => {});
    await q
      .query(
        `update location set order_approval = $2::public.order_approval_mode, invoice_posting = $3::public.invoice_posting_mode,
                invoice_approval_threshold = $4, price_jump_pct = $5, invoice_inbox_email = $6 where id = $1`,
        [siteId, original.approval, original.posting, original.threshold, original.jump, original.inbox],
      )
      .catch(() => {});
    if (salesBefore) await q.query(`update sales_day set net_sales = $3 where location_id = $1 and business_date = $2::date`, [siteId, salesBefore.date, salesBefore.sales]).catch(() => {});
  };

  // ---- people, a second site and the "Scenario" catalog ---------------------------------
  const setup = async () => {
    // Each run gets its own names ("Scenario ...", then "Scenario 2 ..."), so it can be run again on the same database.
    const found = await one<{ n: number }>(
      `select coalesce(max(coalesce(substring(name from '^Scenario (\\d+) ')::int, 1)), 0)::int as n
       from (select name from supplier where location_id = $1 union all select name from storage_area where location_id = $1
             union all select name from item where location_id = $1 union all select name from recipe where location_id = $1) x
       where name like 'Scenario %'`,
      [siteId],
    );
    const run = (found?.n ?? 0) + 1;
    const P = run === 1 ? "Scenario" : `Scenario ${run}`;

    // People are rows in user_role, exactly as the dev seed and the tests make them.
    const person = async (label: string, roles: string[], locationId = siteId) => {
      const email = `scenario-${label}@example.test`;
      const known = await one<{ id: string }>(`select user_id as id from user_role where email = $1 and user_id is not null limit 1`, [email]);
      const id = known?.id ?? randomUUID();
      for (const role of roles) {
        await q.query(`insert into user_role (location_id, user_id, email, role) values ($1, $2, $3, $4::public.app_role) on conflict do nothing`, [locationId, id, email, role]);
      }
      return id;
    };
    const buyer = await person("buyer", ["buyer"]);
    const manager = await person("manager", ["manager"]);
    const counter = await person("counter", ["counter"]);
    const receiver = await person("receiver", ["receiver"]);
    const nobody = randomUUID(); // signed in, but holds no role anywhere

    let other = await one<{ id: string }>(`select id from location where name = 'Scenario Second Site' order by created_at limit 1`);
    other ??= await one<{ id: string }>(
      `insert into location (entity_id, name, timezone) select entity_id, 'Scenario Second Site', timezone from location where id = $1 returning id`,
      [siteId],
    );
    const otherSite = need(other, "The second site").id;
    const outsider = await person("other-site", ["admin", "buyer", "manager", "counter", "receiver"], otherSite);
    // The site's own admin stays an admin of every location, so nothing they could do before is lost.
    await q.query(`insert into user_role (location_id, user_id, role) values ($1, $2, 'admin') on conflict do nothing`, [otherSite, adminId]);

    // The count units the scenario items use, in case this site's list has been trimmed.
    await q.query(
      `update location l set count_units = l.count_units || coalesce((select array_agg(u) from unnest($2::text[]) u where u <> all (l.count_units)), '{}') where l.id = $1`,
      [siteId, ["each", "case", "lb", "oz", "dozen"]],
    );
    await q.query(`update location set price_jump_pct = 10 where id = $1`, [siteId]);

    const admin = <T>(fn: (c: Queryable) => Promise<T>) => as(adminId, fn);
    const area = async (name: string, sortOrder: number) => {
      await admin((c) => saveArea(c, siteId, { name: `${P} ${name}`, sortOrder, active: true }));
      return need(await one<{ id: string }>(`select id from storage_area where location_id = $1 and name = $2`, [siteId, `${P} ${name}`]), `Storage area ${name}`).id;
    };
    const supplier = async (name: string, extra: Partial<SupplierInput> = {}) =>
      need(await admin((c) => saveSupplier(c, siteId, { name: `${P} ${name}`, orderDays: [], active: true, ...extra })), `Supplier ${name}`);
    const item = async (name: string, extra: Partial<ItemInput> = {}) =>
      need(await admin((c) => saveItem(c, siteId, { name: `${P} ${name}`, costGroup: "food", units: [{ unit: "each", factor: 1 }], areaIds: [], reviewed: true, ...extra })), `Item ${name}`);
    const product = async (supplierId: string, itemId: string, p: { code?: string; description: string; pack?: string; per: number; price: number; pricedBy?: "pack" | "weight" }): Promise<Product> => {
      const input: SupplierItemInput = { supplierId, itemId, code: p.code ?? null, description: p.description, packDescription: p.pack ?? null, unitsPerPack: p.per, pricedBy: p.pricedBy ?? "pack", price: p.price };
      const id = need(await admin((c) => saveSupplierItem(c, siteId, input)), `Product ${p.description}`);
      return { id, itemId, supplierId, unitsPerPack: p.per };
    };

    const areas = {
      walkIn: await area("Walk-in", 900),
      dry: await area("Dry Store", 901),
      count: await area("Count Shelf", 902),
      missed: await area("Missed Shelf", 903),
      alert: await area("Alert Shelf", 904),
    };
    const names = { quokka: `${P} Quokka`, wombat: `${P} Wombat`, numbat: `${P} Numbat`, bilby: `${P} Bilby`, dingo: `${P} Dingo`, kookaburra: `${P} Kookaburra`, platypus: `${P} Platypus`, echidna: `${P} Echidna` };
    const sup = {
      // Ordering and receiving. Minimum order $500.
      ord: await supplier("Quokka", { minimumOrder: 500, email: "orders@scenario-quokka.example.test", orderMethod: "email", leadDays: 1 }),
      // A second supplier selling some of the same things for less.
      alt: await supplier("Wombat"),
      // Invoices with no delivery behind them. Prints a "BA" prefix on its codes.
      inv: await supplier("Numbat", { codePrefixes: ["BA"] }),
      // Invoices that match a delivery exactly.
      clean: await supplier("Bilby", { codePrefixes: ["BA"] }),
      // Billed against a delivery with problems.
      three: await supplier("Dingo"),
      // One invoice per posting setting.
      mode: await supplier("Kookaburra"),
      // Order days and cutoff time.
      sched: await supplier("Platypus"),
      // Recipes and food cost.
      rec: await supplier("Echidna"),
    };

    const it = {
      buns: await item("Buns", { units: [{ unit: "each", factor: 1 }, { unit: "case", factor: 48 }], par: 96, areaIds: [areas.walkIn] }),
      chicken: await item("Chicken Thigh", { units: [{ unit: "lb", factor: 1 }], isCatchWeight: true, requiresTemperature: true, areaIds: [areas.walkIn] }),
      milk: await item("Milk", { costGroup: "beverage", requiresTemperature: true, areaIds: [areas.walkIn] }),
      cups: await item("Cups", { costGroup: "packaging", areaIds: [areas.walkIn] }),
      lettuce: await item("Lettuce", { areaIds: [areas.walkIn] }),
      flour: await item("Flour", { par: 100, areaIds: [areas.dry] }),
      sugar: await item("Sugar", { par: 100, areaIds: [areas.dry] }),
      ketchup: await item("Ketchup"),
      pickles: await item("Pickles"),
      lids: await item("Lids", { costGroup: "packaging" }),
      relish: await item("Relish"),
      romaine: await item("Romaine"),
      eggs: await item("Eggs"),
      cheese: await item("Cheddar", { units: [{ unit: "oz", factor: 1 }] }),
      oil: await item("Fryer Oil"),
      salt: await item("Salt"),
      apples: await item("Count Apples", { areaIds: [areas.count] }),
      bananas: await item("Count Bananas", { areaIds: [areas.count] }),
      cherries: await item("Count Cherries", { units: [{ unit: "each", factor: 1 }, { unit: "case", factor: 12 }], areaIds: [areas.count] }),
      missed: await item("Missed Melons", { areaIds: [areas.missed] }),
      tomatoes: await item("Alert Tomatoes", { par: 20, min: 10, areaIds: [areas.alert] }),
      recipeBun: await item("Recipe Bun"),
      recipeMayo: await item("Recipe Mayo", { units: [{ unit: "oz", factor: 1 }, { unit: "lb", factor: 16 }] }),
      recipeGarnish: await item("Recipe Garnish", { reviewed: false }),
      recipeCup: await item("Recipe Cup", { costGroup: "packaging" }),
      recipeSoap: await item("Recipe Soap", { costGroup: "supplies" }),
    };

    const p = {
      // Quokka: ordering and receiving
      buns: await product(sup.ord, it.buns, { code: "BUN-0048", description: "Scenario brioche bun 4in", pack: "48 EA", per: 48, price: 24 }),
      chicken: await product(sup.ord, it.chicken, { code: "CHK-40", description: "Scenario chicken thigh 40 lb", pack: "40 LB", per: 40, price: 2, pricedBy: "weight" }),
      milk: await product(sup.ord, it.milk, { code: "MLK-4", description: "Scenario whole milk", pack: "4 x 1 GAL", per: 4, price: 16 }),
      cups: await product(sup.ord, it.cups, { code: "CUP-1000", description: "Scenario cold cups 16 oz", pack: "1000 CT", per: 1000, price: 50 }),
      lettuce: await product(sup.ord, it.lettuce, { code: "LET-24", description: "Scenario iceberg lettuce", pack: "24 CT", per: 24, price: 30 }),
      flour: await product(sup.ord, it.flour, { code: "FLR-24", description: "Scenario flour bags", pack: "24 CT", per: 24, price: 18 }),
      sugar: await product(sup.ord, it.sugar, { code: "SGR-10", description: "Scenario sugar bags", pack: "10 CT", per: 10, price: 9 }),
      // Wombat: cheaper per bun (10 / 24 = $0.42 against 24 / 48 = $0.50)
      bunsAlt: await product(sup.alt, it.buns, { code: "W-BUN", description: "Scenario bun 24 pack", pack: "24 EA", per: 24, price: 10 }),
      apples: await product(sup.alt, it.apples, { code: "W-APL", description: "Scenario apples", pack: "10 CT", per: 10, price: 5 }),
      tomatoes: await product(sup.alt, it.tomatoes, { code: "W-TOM", description: "Scenario tomatoes", pack: "10 CT", per: 10, price: 8 }),
      // Numbat: invoices
      ketchup: await product(sup.inv, it.ketchup, { code: "JUI-SDL1232", description: "Scenario ketchup 1 gal", pack: "6 x 1 GAL", per: 6, price: 30 }),
      pickles: await product(sup.inv, it.pickles, { code: "29431", description: "Scenario pickle chips", pack: "4 x 1 GAL", per: 4, price: 20 }),
      lids: await product(sup.inv, it.lids, { code: "ZCN201", description: "Scenario cup lids", pack: "1000 CT", per: 1000, price: 40 }),
      relish: await product(sup.inv, it.relish, { code: "REL-1", description: "Scenario sweet relish", pack: "4 x 1 GAL", per: 4, price: 20 }),
      romaine24: await product(sup.inv, it.romaine, { description: "Scenario romaine hearts", pack: "24 CT", per: 24, price: 30 }),
      romaine12: await product(sup.inv, it.romaine, { description: "Scenario romaine hearts", pack: "12 CT", per: 12, price: 16 }),
      eggs: await product(sup.inv, it.eggs, { code: "EGG-15DZ", description: "Scenario eggs large", pack: "15 DZ", per: 180, price: 45 }),
      cheese: await product(sup.inv, it.cheese, { code: "CHS-5", description: "Scenario cheddar block", pack: "5 LB", per: 80, price: 20 }),
      oil: await product(sup.inv, it.oil, { code: "OIL-35", description: "Scenario fryer oil", pack: "35 LB", per: 1, price: 40 }),
      salt: await product(sup.inv, it.salt, { code: "SLT-1", description: "Scenario kosher salt", pack: "3 LB", per: 1, price: 10 }),
      // Bilby: the same three coded products, delivered and billed cleanly
      cleanKetchup: await product(sup.clean, it.ketchup, { code: "JUI-SDL1232", description: "Scenario ketchup 1 gal", pack: "6 x 1 GAL", per: 6, price: 30 }),
      cleanPickles: await product(sup.clean, it.pickles, { code: "29431", description: "Scenario pickle chips", pack: "4 x 1 GAL", per: 4, price: 20 }),
      cleanLids: await product(sup.clean, it.lids, { code: "ZCN201", description: "Scenario cup lids", pack: "1000 CT", per: 1000, price: 40 }),
      // Dingo: three-way match
      threeKetchup: await product(sup.three, it.ketchup, { code: "D-KET", description: "Scenario ketchup 1 gal", pack: "6 x 1 GAL", per: 6, price: 30 }),
      threePickles: await product(sup.three, it.pickles, { code: "D-PKL", description: "Scenario pickle chips", pack: "4 x 1 GAL", per: 4, price: 20 }),
      threeLids: await product(sup.three, it.lids, { code: "D-LID", description: "Scenario cup lids", pack: "1000 CT", per: 1000, price: 40 }),
      threeRelish: await product(sup.three, it.relish, { code: "D-REL", description: "Scenario sweet relish", pack: "4 x 1 GAL", per: 4, price: 20 }),
      // Kookaburra: posting settings
      modeKetchup: await product(sup.mode, it.ketchup, { code: "K-KET", description: "Scenario ketchup 1 gal", pack: "6 x 1 GAL", per: 6, price: 30 }),
      // Echidna: recipes
      recipeBun: await product(sup.rec, it.recipeBun, { code: "RB1", description: "Scenario sesame bun", pack: "48 EA", per: 48, price: 24 }),
      recipeMayo: await product(sup.rec, it.recipeMayo, { code: "RM1", description: "Scenario mayo 1 gal", pack: "1 GAL", per: 128, price: 12.8 }),
      recipeGarnish: await product(sup.rec, it.recipeGarnish, { code: "RG1", description: "Scenario garnish", pack: "10 CT", per: 10, price: 5 }),
      recipeCup: await product(sup.rec, it.recipeCup, { code: "RC1", description: "Scenario paper cup", pack: "1000 CT", per: 1000, price: 50 }),
      recipeSoap: await product(sup.rec, it.recipeSoap, { code: "RS1", description: "Scenario dish soap", pack: "1 GAL", per: 1, price: 20 }),
    };

    // "An active supplier with at least 3 priced products" from the catalog that was already there,
    // for the everyday order and delivery. Falls back to the scenario supplier on an empty catalog.
    const usable = `si.active and i.active and si.last_price > 0 and si.priced_by = 'pack' and not i.is_catch_weight and not i.requires_temperature`;
    const real = await one<{ id: string; name: string }>(
      `select s.id, s.name from supplier s
       where s.location_id = $1 and s.active and s.name not like 'Scenario%'
         and (select count(distinct si.item_id) from supplier_item si join item i on i.id = si.item_id where si.supplier_id = s.id and ${usable}) >= 3
       order by s.name, s.id limit 1`,
      [siteId],
    );
    const realProducts = real
      ? await sql<Product>(
          `select x.id, x."itemId", x."supplierId", x."unitsPerPack" from (
             select distinct on (si.item_id) si.id, si.item_id as "itemId", si.supplier_id as "supplierId", si.units_per_pack::float8 as "unitsPerPack", si.description
             from supplier_item si join item i on i.id = si.item_id where si.supplier_id = $1 and ${usable} order by si.item_id, si.description, si.id) x
           order by x.description, x.id limit 3`,
          [real.id],
        )
      : [];
    const everyday = real && realProducts.length === 3
      ? { supplierId: real.id, label: "a supplier from the existing catalog", products: realProducts }
      : { supplierId: sup.ord, label: `${names.quokka}`, products: [p.lettuce, p.cups, p.sugar] };

    return { run, P, buyer, manager, counter, receiver, nobody, outsider, otherSite, areas, sup, names, it, p, everyday };
  };

  let w: Awaited<ReturnType<typeof setup>>;
  try {
    w = await setup();
  } catch (err) {
    await restore();
    return [{ group: "Setup", name: "The scenario people, second site and catalog can be created", ok: false, detail: `Setup stopped, so no scenario was run: ${firstLine(err)}` }];
  }
  const { buyer, manager, counter, receiver, sup, p, it, names, P } = w;
  // A throwaway database does not refresh its statistics by itself; without them the order sheet
  // for every supplier takes minutes on a big catalog. Harmless on a real one.
  await q.query(`analyze`).catch(() => undefined);

  // ---- helpers the scenarios share -------------------------------------------------------
  const stock = async (product: Product) => {
    const line = (await getOrderSheet(q, siteId, product.supplierId)).find((l) => l.supplierItemId === product.id);
    return need(line, "The product on the order screen");
  };
  const orderStatus = async (orderId: string) => (await one<{ status: string }>(`select status::text as status from purchase_order where id = $1`, [orderId]))?.status ?? "missing";
  const placeOrder = (userId: string, supplierId: string, lines: { supplierItemId: string; qty: number }[]) =>
    as(userId, (c) => createOrder(c, siteId, { supplierId, lines, notes: "Scenario test order" }));
  /** An order the buyer placed and sent, ready to be received. */
  const sentOrder = async (supplierId: string, lines: { supplierItemId: string; qty: number }[]): Promise<OrderDetail> => {
    await approval("none");
    const order = await placeOrder(buyer, supplierId, lines);
    await as(buyer, (c) => markOrderSent(c, siteId, order.id, "email"));
    return need(await as(buyer, (c) => getOrder(c, siteId, order.id)), "The order");
  };
  const lineOf = (order: OrderDetail, product: Product) => need(order.lines.find((l) => l.supplierItemId === product.id), "The order line");
  const receive = (userId: string, supplierId: string, lines: ReceiveLineInput[], opts: { orderId?: string; clientId?: string } = {}) =>
    as(userId, (c) => submitReceipt(c, siteId, { supplierId, orderId: opts.orderId ?? null, userId, receiverName: "Scenario Receiver", lines, clientId: opts.clientId ?? null }));
  const alerts = (type: string, key: string, value: string) =>
    sql<{ id: string; resolved: boolean; payload: Record<string, unknown> }>(
      `select id, (resolved_at is not null) as resolved, payload from alert where location_id = $1 and type::text = $2 and payload ->> $3 = $4 order by created_at`,
      [siteId, type, key, value],
    );
  const creditsFor = (where: string, id: string) =>
    sql<{ id: string; reason: string; status: string; qty: number | null; amount: number | null; invoiceLineId: string | null; receiptLineId: string | null }>(
      `select c.id, c.reason::text as reason, c.status::text as status, c.qty::float8 as qty, c.amount::float8 as amount, c.invoice_line_id as "invoiceLineId", c.receipt_line_id as "receiptLineId"
       from credit c where c.location_id = $1 and ${where} order by c.created_at`,
      [siteId, id],
    );
  const count = (userId: string, areaId: string, entries: CountEntry[], opts: { clientId?: string; recounted?: string[] } = {}) =>
    as(userId, (c) => submitCount(c, siteId, { areaId, userId, clientId: opts.clientId ?? randomUUID(), entries, recounted: opts.recounted }));
  const dueAlerts = () => as(buyer, (c) => raiseDueAlerts(c, siteId));

  /** What the reader would hand over for an invoice: the lines as printed, and a total that adds up unless said otherwise. */
  const bill = (supplierName: string | null, number: string, lines: Bill[], over: Partial<InvoiceRead> = {}): InvoiceRead => {
    const total = round2(lines.reduce((sum, l) => sum + l.line_total, 0));
    return {
      is_invoice: true,
      supplier_name: supplierName,
      supplier_address: null,
      supplier_phone: null,
      invoice_number: `SCN-${w.run}-${number}`,
      invoice_date: today,
      subtotal: total,
      tax: null,
      total,
      lines: lines.map((l) => ({ type: "item", code: null, pack: null, qty: null, unit: null, unit_price: null, ...l })),
      ...over,
    };
  };
  const item = (code: string | null, description: string, qty: number, unit: string, unitPrice: number, pack: string | null = null): Bill => ({
    type: "item", code, description, pack, qty, unit, unit_price: unitPrice, line_total: round2(qty * unitPrice),
  });
  const arrive = (read: InvoiceRead, userId = buyer) => as(userId, (c) => createInvoice(c, siteId, { read }));
  const invoice = async (invoiceId: string) =>
    need(
      await one<{ status: string; holdReason: string | null; needsApproval: boolean; supplierId: string | null; receiptId: string | null; total: number | null }>(
        `select status::text as status, hold_reason as "holdReason", needs_approval as "needsApproval", supplier_id as "supplierId", receipt_id as "receiptId", total::float8 as total
         from invoice where id = $1`,
        [invoiceId],
      ),
      "The invoice",
    );
  const invoiceLines = (invoiceId: string) =>
    sql<InvoiceLineState>(
      `select id, line_type::text as type, raw_code as code, raw_description as description, supplier_item_id as "supplierItemId", converted_qty::float8 as converted,
              needs_review as review, review_reason as reason, price_flagged as flagged, price_change_pct::float8 as pct, three_way as "threeWay",
              credit_qty::float8 as "creditQty", credit_amount::float8 as "creditAmount"
       from invoice_line where invoice_id = $1 order by line_number`,
      [invoiceId],
    );
  const price = async (product: Product) => (await one<{ price: number | null }>(`select last_price::float8 as price from supplier_item where id = $1`, [product.id]))?.price ?? null;

  try {
    // =====================================================================================
    // Ordering
    // =====================================================================================
    const G1 = "Ordering";
    const everyday = w.everyday;
    const everydayLines = everyday.products.map((x) => ({ supplierItemId: x.id, qty: 1 }));
    let waiting: string | undefined;
    let editable: OrderDetail | undefined;
    let lateOrder: string | undefined;

    await check(G1, "When the site needs a manager's approval, a buyer's order waits for it", async () => {
      await approval("manager");
      const order = await placeOrder(buyer, everyday.supplierId, everydayLines);
      waiting = order.id;
      must(order.status === "pending_approval", `The order should be waiting for approval, but it was "${order.status}".`);
      return `With approval switched on, a buyer ordered 3 products from ${everyday.label} and the order stopped at "Waiting for approval".`;
    });
    await check(G1, "A buyer cannot approve an order", async () => {
      const id = need(waiting, "The waiting order");
      const done = await as(buyer, (c) => approveOrder(c, siteId, id));
      const status = await orderStatus(id);
      must(!done && status === "pending_approval", `The buyer's approval should be refused, but the order is now "${status}".`);
      return "The buyer who placed the order tried to approve it and the app refused; the order is still waiting.";
    });
    await check(G1, "A manager can approve the order", async () => {
      const id = need(waiting, "The waiting order");
      const done = await as(manager, (c) => approveOrder(c, siteId, id));
      const status = await orderStatus(id);
      must(done && status === "approved", `The manager's approval should go through, but the order is "${status}".`);
      return `A manager approved the same order and it moved to "Ready to send".`;
    });
    await check(G1, "A buyer who changes an approved order sends it back for approval", async () => {
      const id = need(waiting, "The approved order");
      await approval("manager");
      const order = need(await as(buyer, (c) => getOrder(c, siteId, id)), "The order");
      const status = await as(buyer, (c) => updateOrderLines(c, siteId, id, [{ lineId: order.lines[0].id, qty: 5 }]));
      must(status === "pending_approval", `After the buyer changed an amount the order should wait for approval again, but it is "${status}".`);
      must(await as(manager, (c) => approveOrder(c, siteId, id)), "The manager could not approve the changed order.");
      return "The buyer raised one amount to 5 on the approved order; it went back to waiting, and the manager approved it again.";
    });
    await check(G1, "When the site needs no approval, an order goes straight through", async () => {
      await approval("none");
      const order = await placeOrder(buyer, everyday.supplierId, everydayLines);
      must(order.status === "approved", `The order should be ready to send at once, but it was "${order.status}".`);
      editable = need(await as(buyer, (c) => getOrder(c, siteId, order.id)), "The order");
      return `With approval switched off, the same buyer's order was "Ready to send" immediately.`;
    });
    await check(G1, "An order below the supplier's minimum shows the minimum beside the order total", async () => {
      await approval("none");
      const order = await placeOrder(buyer, sup.ord, [{ supplierItemId: p.buns.id, qty: 1 }]);
      lateOrder = order.id;
      const detail = need(await as(buyer, (c) => getOrder(c, siteId, order.id)), "The order");
      must(detail.supplierMinimum === 500 && near(detail.total, 24), `Expected a $24.00 order against a $500.00 minimum, but the app shows ${usd(detail.total)} against ${detail.supplierMinimum}.`);
      return `One case of buns (${usd(detail.total)}) was ordered from a supplier whose minimum is ${usd(500)}; the order carries both figures so the screen can warn it is under the minimum.`;
    });

    await check(G1, "Ordering after the supplier's cutoff time is warned about", async () => {
      await as(adminId, (c) => saveSupplier(c, siteId, { id: sup.sched, name: names.platypus, orderDays: [], cutoffTime: "00:00", active: true }));
      const warned = await as(buyer, (c) => getOrderWarnings(c, siteId, sup.sched));
      must(warned.pastCutoff, "The supplier's cutoff is midnight, so any order today is late, but no cutoff warning came back.");
      return "A supplier whose cutoff is 12:00 AM was opened on the order screen and the app flagged that today's cutoff has passed.";
    });
    await check(G1, "Ordering on a day the supplier does not take orders is warned about", async () => {
      const dow = need(await one<{ dow: number; time: string }>(`select extract(dow from now() at time zone timezone)::int as dow, to_char(now() at time zone timezone, 'HH24:MI') as time from location where id = $1`, [siteId]), "The site's clock");
      await as(adminId, (c) => saveSupplier(c, siteId, { id: sup.sched, name: names.platypus, orderDays: [(dow.dow + 1) % 7], cutoffTime: null, active: true }));
      const wrongDay = await as(buyer, (c) => getOrderWarnings(c, siteId, sup.sched));
      must(wrongDay.notAnOrderDay && !wrongDay.pastCutoff, "The supplier only takes orders tomorrow, but the app did not say today is not an order day.");
      await as(adminId, (c) => saveSupplier(c, siteId, { id: sup.sched, name: names.platypus, orderDays: [dow.dow], cutoffTime: dow.time < "23:50" ? "23:59" : null, active: true }));
      const fine = await as(buyer, (c) => getOrderWarnings(c, siteId, sup.sched));
      must(!fine.notAnOrderDay && !fine.pastCutoff, "Today is an order day and the cutoff has not passed, but the app still warned.");
      return "With the supplier set to take orders only tomorrow the app warned that today is not an order day; set to today with a late cutoff, it gave no warning.";
    });

    await check(G1, "Amounts on an order can be changed, and a line removed, before it is sent", async () => {
      const order = need(editable, "The order to change");
      const status = await as(buyer, (c) => updateOrderLines(c, siteId, order.id, [{ lineId: order.lines[0].id, qty: 3 }, { lineId: order.lines[1].id, qty: 0 }]));
      const after = need(await as(buyer, (c) => getOrder(c, siteId, order.id)), "The order");
      const first = after.lines.find((l) => l.id === order.lines[0].id);
      must(status === "approved" && after.lines.length === 2 && first?.qty === 3, `Expected 2 lines with the first at 3, but the order has ${after.lines.length} lines and the first is ${first?.qty}.`);
      editable = after;
      return "On a 3-line order the buyer raised one amount to 3 and set another to 0: the order now has 2 lines, the first at 3, and is still ready to send.";
    });
    await check(G1, "An order can be cancelled, once", async () => {
      await approval("none");
      const order = await placeOrder(buyer, everyday.supplierId, [everydayLines[0]]);
      const first = await as(buyer, (c) => cancelOrder(c, siteId, order.id));
      const again = await as(buyer, (c) => cancelOrder(c, siteId, order.id));
      const status = await orderStatus(order.id);
      must(first && !again && status === "cancelled", `Expected the order to be cancelled once, but its status is "${status}".`);
      const late = await refusal(() => receive(receiver, everyday.supplierId, [], { orderId: order.id }));
      must(late, "A cancelled order could still be received.");
      return "The buyer cancelled an order; cancelling it a second time did nothing, and the door could not receive against it.";
    });
    await check(G1, "An order is marked as sent, and cannot be changed after that", async () => {
      const order = need(editable, "The order to send");
      const sent = await as(buyer, (c) => markOrderSent(c, siteId, order.id, "email"));
      const after = need(await as(buyer, (c) => getOrder(c, siteId, order.id)), "The order");
      must(sent && after.status === "sent" && after.sentVia === "email", `The order should be "sent" by email, but it is "${after.status}".`);
      const refused = await refusal(() => as(buyer, (c) => updateOrderLines(c, siteId, order.id, [{ lineId: after.lines[0].id, qty: 9 }])));
      must(refused, "A sent order could still be changed.");
      return `The buyer marked the order as sent by email; a later attempt to change an amount was refused ("${refused}").`;
    });
    await check(G1, "The supplier opens the tracked link and sees the order without prices", async () => {
      const order = need(editable, "The sent order");
      const view = need(await openSupplierOrder(q, order.trackingToken), "The supplier's view of the order");
      const keys = [...Object.keys(view), ...Object.keys(view.lines[0] ?? {})];
      must(view.lines.length === 2 && !keys.some((k) => /price|total|cost/i.test(k)), "The supplier's page should list the 2 lines with no prices.");
      const after = need(await as(buyer, (c) => getOrder(c, siteId, order.id)), "The order");
      must(after.openedAt, "Opening the link was not recorded on the order.");
      must((await openSupplierOrder(q, randomUUID())) === null, "A made-up link showed an order.");
      return `The supplier's link showed the 2 lines and quantities with no prices, and the buyer now sees it was opened (${after.openedAt}); a made-up link shows nothing.`;
    });
    await check(G1, "The supplier confirms the order from the link, once", async () => {
      const order = need(editable, "The sent order");
      const unsent = need(waiting, "The approved order");
      const unsentToken = need(await one<{ token: string }>(`select tracking_token as token from purchase_order where id = $1`, [unsent]), "The order link").token;
      must(!(await confirmSupplierOrder(q, unsentToken)), "An order that was never sent could be confirmed.");
      const first = await confirmSupplierOrder(q, order.trackingToken);
      const again = await confirmSupplierOrder(q, order.trackingToken);
      const after = need(await as(buyer, (c) => getOrder(c, siteId, order.id)), "The order");
      must(first && !again && after.confirmedAt, "The supplier's confirmation was not recorded exactly once.");
      return `The supplier pressed Confirm on the sent order and the buyer sees it (${after.confirmedAt}); a second press did nothing, and an order that was never sent could not be confirmed.`;
    });

    await check(G1, "Fill-to-par: an item below par gets a suggested amount, an item at par gets none", async () => {
      await count(counter, w.areas.dry, [{ itemId: it.flour, qty: { each: 20 } }, { itemId: it.sugar, qty: { each: 100 } }]);
      const sheet = await as(buyer, (c) => getOrderSheet(c, siteId, sup.ord));
      const flour = need(sheet.find((l) => l.supplierItemId === p.flour.id), "Flour on the order screen");
      const sugar = need(sheet.find((l) => l.supplierItemId === p.sugar.id), "Sugar on the order screen");
      must(flour.onHand === 20 && flour.suggested === 4, `Flour: 20 on hand against a par of 100 in packs of 24 should suggest 4 packs, but the app suggests ${flour.suggested} (on hand ${flour.onHand}).`);
      must(sugar.onHand === 100 && sugar.suggested === 0, `Sugar is at par, so nothing should be suggested, but the app suggests ${sugar.suggested}.`);
      const plan = need(await as(buyer, (c) => getOrderPlan(c, siteId, sup.ord)), "The order plan");
      const planFlour = plan.lines.find((l) => l.supplierItemId === p.flour.id)?.suggested;
      const planSugar = plan.lines.find((l) => l.supplierItemId === p.sugar.id)?.suggested;
      must(planFlour === 4 && planSugar === 0, `The order plan should suggest 4 and 0, but it suggests ${planFlour} and ${planSugar}.`);
      return "Flour was counted at 20 against a par of 100 (packs of 24): the order screen suggested 4 packs. Sugar was counted at its par of 100: nothing was suggested.";
    });
    await check(G1, "What is already on order is not suggested again", async () => {
      await approval("none");
      await placeOrder(buyer, sup.ord, [{ supplierItemId: p.flour.id, qty: 4 }]);
      const flour = need((await as(buyer, (c) => getOrderSheet(c, siteId, sup.ord))).find((l) => l.supplierItemId === p.flour.id), "Flour on the order screen");
      must(flour.onOrder === 96 && flour.suggested === 0, `With 4 packs (96) on order nothing more should be suggested, but the app shows ${flour.onOrder} on order and suggests ${flour.suggested}.`);
      return "After the 4 suggested packs of flour were ordered, the order screen showed 96 on order and suggested nothing more.";
    });
    await check(G1, "The all-suppliers order sheet marks the usual supplier and the cheapest one", async () => {
      const sheet = await as(buyer, (c) => getOrderSheetAll(c, siteId));
      const buns = need(sheet.items.find((i) => i.itemId === it.buns), "Buns on the order sheet");
      const usual = buns.options.filter((o) => o.usual);
      const cheapest = buns.options.filter((o) => o.cheapest);
      const ordered = await one(`select 1 from purchase_order_line pl join purchase_order po on po.id = pl.purchase_order_id and po.status <> 'cancelled' where pl.supplier_item_id = $1 limit 1`, [p.buns.id]);
      const expectUsual = ordered ? p.buns.id : p.bunsAlt.id;
      must(buns.options.length === 2 && usual.length === 1 && cheapest.length === 1, `Buns should list 2 suppliers with one usual and one cheapest, but there are ${buns.options.length} with ${usual.length} usual and ${cheapest.length} cheapest.`);
      must(cheapest[0].supplierItemId === p.bunsAlt.id, "The cheapest mark is not on the supplier with the lower price per bun.");
      must(usual[0].supplierItemId === expectUsual, "The usual mark is not on the supplier the buns were last ordered from.");
      must(sheet.suppliers[sup.ord]?.minimum === 500, "The sheet does not carry the supplier's $500 minimum for the running total.");
      return `Buns are sold by two suppliers: the sheet marked ${names.quokka} (last ordered from) as usual and ${names.wombat} (${usd(cheapest[0].perUnit ?? 0)} a bun against ${usd(usual[0].perUnit ?? 0)}) as cheapest, and carries the $500.00 minimum.`;
    });
    await check(G1, "Filling in the all-suppliers sheet makes one order per supplier", async () => {
      await approval("none");
      const made = await as(buyer, (c) => createOrdersFromSheet(c, siteId, [{ supplierItemId: p.sugar.id, qty: 1 }, { supplierItemId: p.bunsAlt.id, qty: 1 }]));
      must(made.length === 2 && new Set(made.map((m) => m.supplierName)).size === 2, `Two suppliers were on the sheet, so 2 orders were expected, but ${made.length} were made.`);
      for (const m of made) await as(buyer, (c) => cancelOrder(c, siteId, m.id));
      return `Amounts for products from two suppliers were entered on one sheet and the app made 2 orders (${made.map((m) => m.supplierName).join(" and ")}); both were then cancelled to keep stock figures tidy.`;
    });
    await check(G1, "An order not received on its delivery day raises an alert", async () => {
      const id = need(lateOrder, "The open order");
      await q.query(`update purchase_order set expected_delivery_date = (select (now() at time zone l.timezone)::date - 1 from location l where l.id = $1) where id = $2`, [siteId, id]);
      await dueAlerts();
      const raised = (await alerts("order_not_received", "order_id", id)).filter((a) => !a.resolved);
      const row = (await as(buyer, (c) => listOrders(c, siteId, true))).find((o) => o.id === id);
      must(raised.length === 1, `One "order not received" alert was expected for the late order, but there are ${raised.length}.`);
      return `An open order's delivery day was moved to yesterday: the alert check raised one "Order not received" alert${row?.isLate ? " and the orders list shows it as late" : ""}.`;
    });

    // =====================================================================================
    // Receiving
    // =====================================================================================
    const G2 = "Receiving";
    let shortReceipt: string | undefined;
    let noOrderReceipt: string | undefined;

    await check(G2, "A full delivery closes the order and raises stock", async () => {
      const order = need(editable, "The sent order");
      const product = need(everyday.products.find((x) => x.id === order.lines[0].supplierItemId), "The ordered product");
      const before = (await stock(product)).onHand;
      must((await orderStatus(order.id)) === "sent", "The order should still be open until the delivery is received.");
      await receive(receiver, everyday.supplierId, order.lines.map((l) => ({ supplierItemId: l.supplierItemId, orderLineId: l.id, qtyReceived: l.qty })), { orderId: order.id });
      const after = (await stock(product)).onHand;
      const status = await orderStatus(order.id);
      const expected = order.lines[0].qty * product.unitsPerPack;
      must(status === "received", `Receiving should close the order, but it is "${status}".`);
      must(near(after - before, expected), `Stock should rise by ${expected}, but it went from ${before} to ${after}.`);
      const again = await refusal(() => receive(receiver, everyday.supplierId, order.lines.map((l) => ({ supplierItemId: l.supplierItemId, orderLineId: l.id, qtyReceived: l.qty })), { orderId: order.id }));
      must(again, "The same order could be received a second time.");
      return `A receiver checked in everything on the sent order: the order closed, stock of the first item rose by ${expected} (from ${before} to ${after}), and receiving the order again was refused.`;
    });
    await check(G2, "A short delivery adds only what came and alerts the buyer", async () => {
      const order = await sentOrder(sup.ord, [{ supplierItemId: p.lettuce.id, qty: 4 }]);
      const before = (await stock(p.lettuce)).onHand;
      shortReceipt = await receive(receiver, sup.ord, [{ supplierItemId: p.lettuce.id, orderLineId: lineOf(order, p.lettuce).id, qtyReceived: 3, problem: "short", note: "Scenario: one case missing" }], { orderId: order.id });
      const after = (await stock(p.lettuce)).onHand;
      const raised = await alerts("shortage", "receipt_id", shortReceipt);
      must(near(after - before, 72), `3 of 4 cases (24 each) came, so stock should rise by 72, but it rose by ${after - before}.`);
      must(raised.length === 1, `One "short delivery" alert was expected, but there are ${raised.length}.`);
      must((await orderStatus(order.id)) === "received", "The order did not close.");
      return "4 cases of lettuce were ordered and 3 arrived, marked short: stock rose by 72 (3 cases), the order closed, and a \"Short delivery\" alert was raised for the buyer.";
    });

    const problems = once("The delivery with damaged, wrong and substituted items", async () => {
      const order = await sentOrder(sup.ord, [{ supplierItemId: p.buns.id, qty: 2 }, { supplierItemId: p.cups.id, qty: 1 }, { supplierItemId: p.sugar.id, qty: 1 }]);
      const before = (await stock(p.buns)).onHand;
      const receiptId = await receive(
        receiver,
        sup.ord,
        [
          { supplierItemId: p.buns.id, orderLineId: lineOf(order, p.buns).id, qtyReceived: 2, problem: "damaged", note: "Scenario: crushed box" },
          { supplierItemId: p.cups.id, orderLineId: lineOf(order, p.cups).id, qtyReceived: 1, problem: "wrong_item", note: "Scenario: 12 oz cups came" },
          { supplierItemId: p.sugar.id, orderLineId: lineOf(order, p.sugar).id, qtyReceived: 1, problem: "substitution", note: "Scenario: brown sugar sent" },
        ],
        { orderId: order.id },
      );
      const lines = await sql<{ productId: string; id: string; problem: string | null; note: string | null; qty: number }>(
        `select supplier_item_id as "productId", id, problem::text as problem, note, qty_received::float8 as qty from receipt_line where receipt_id = $1`,
        [receiptId],
      );
      const credits = (await sql<{ n: number }>(`select count(*)::int as n from credit c join receipt_line rl on rl.id = c.receipt_line_id where rl.receipt_id = $1`, [receiptId]))[0].n;
      return { receiptId, lines, credits, bunsRose: (await stock(p.buns)).onHand - before, status: await orderStatus(order.id) };
    });
    for (const [problem, product, label, came] of [
      ["damaged", p.buns, "Damaged goods are", "2 cases of buns"],
      ["wrong_item", p.cups, "A wrong item is", "1 case of cups"],
      ["substitution", p.sugar, "A substitution is", "1 pack of sugar"],
    ] as const) {
      await check(G2, `${label} recorded on the delivery with a note`, async () => {
        const d = await problems();
        const line = d.lines.find((l) => l.productId === product.id);
        must(line?.problem === problem && line.note, `The line should be saved as "${problem}" with a note, but it was saved as "${line?.problem}".`);
        must(d.status === "received", "The order did not close.");
        if (problem === "damaged") must(near(d.bunsRose, 96), `The accepted cases should be in stock (+96), but stock rose by ${d.bunsRose}.`);
        must(d.credits === 0, "A credit was made by itself; only refused items should do that.");
        return `Accepted at the door and marked "${problem.replace("_", " ")}" (${came}): the delivery line keeps the problem and the note ("${line.note}"), the goods are in stock, and no credit is made automatically (a credit for it is added by hand).`;
      });
    }

    await check(G2, "A refused case becomes a credit at once and never enters stock", async () => {
      const order = await sentOrder(sup.ord, [{ supplierItemId: p.buns.id, qty: 2 }, { supplierItemId: p.lettuce.id, qty: 1 }]);
      const bunsBefore = (await stock(p.buns)).onHand;
      const lettuceBefore = (await stock(p.lettuce)).onHand;
      const receiptId = await receive(
        receiver,
        sup.ord,
        [
          { supplierItemId: p.buns.id, orderLineId: lineOf(order, p.buns).id, qtyReceived: 2, problem: "refused", note: "Scenario: mouldy, sent back" },
          { supplierItemId: p.lettuce.id, orderLineId: lineOf(order, p.lettuce).id, qtyReceived: 1 },
        ],
        { orderId: order.id },
      );
      const credits = await creditsFor(`c.receipt_line_id in (select id from receipt_line where receipt_id = $2)`, receiptId);
      const bunsAfter = (await stock(p.buns)).onHand;
      const lettuceAfter = (await stock(p.lettuce)).onHand;
      must(credits.length === 1 && credits[0].reason === "refused" && credits[0].qty === 2 && near(credits[0].amount ?? 0, 48), `One refused credit for 2 cases (${usd(48)}) was expected, but found ${credits.length} (${credits[0]?.qty} for ${credits[0]?.amount}).`);
      must(near(bunsAfter, bunsBefore), `Refused buns must not enter stock, but stock went from ${bunsBefore} to ${bunsAfter}.`);
      must(near(lettuceAfter - lettuceBefore, 24), "The accepted lettuce did not enter stock.");
      must((await orderStatus(order.id)) === "received", "The order did not close.");
      return `2 cases of buns were refused at the door and 1 case of lettuce accepted: a ${usd(48)} credit for the buns was open the moment the delivery was submitted, bun stock did not move, lettuce rose by 24, and the order closed.`;
    });
    await check(G2, "A delivery with no order can still be received (by a receiver)", async () => {
      const before = (await stock(p.cups)).onHand;
      noOrderReceipt = await receive(receiver, sup.ord, [{ supplierItemId: p.cups.id, qtyReceived: 1 }]);
      const after = (await stock(p.cups)).onHand;
      const row = await one<{ orderId: string | null; by: string | null }>(`select purchase_order_id as "orderId", received_by as by from receipt where id = $1`, [noOrderReceipt]);
      must(row && row.orderId === null && row.by === receiver, "The delivery was not saved as a delivery with no order.");
      must(near(after - before, 1000), `Stock should rise by 1000 cups, but it rose by ${after - before}.`);
      return "A person who is only a receiver checked in 1 case of cups that nobody had ordered: the delivery was saved with no order attached and stock rose by 1,000.";
    });
    await check(G2, "A catch-weight product needs its actual weight, and stock rises by that weight", async () => {
      const order = await sentOrder(sup.ord, [{ supplierItemId: p.chicken.id, qty: 1 }]);
      const line = lineOf(order, p.chicken);
      const refused = await refusal(() => receive(receiver, sup.ord, [{ supplierItemId: p.chicken.id, orderLineId: line.id, qtyReceived: 1, temperatureF: 36 }], { orderId: order.id }));
      must(refused && /weight/i.test(refused), `Receiving chicken with no weight should be refused, but the app said: ${refused ?? "nothing"}.`);
      const before = (await stock(p.chicken)).onHand;
      await receive(receiver, sup.ord, [{ supplierItemId: p.chicken.id, orderLineId: line.id, qtyReceived: 1, weightLb: 38.6, temperatureF: 36 }], { orderId: order.id });
      const after = (await stock(p.chicken)).onHand;
      must(near(after - before, 38.6), `Stock should rise by the 38.6 lb weighed (not the nominal 40), but it rose by ${round2(after - before)}.`);
      return `A 40 lb case of chicken could not be received without its weight ("${refused}"); entered at 38.6 lb, stock rose by exactly 38.6 lb.`;
    });
    await check(G2, "A cold item needs a temperature at the door", async () => {
      const order = await sentOrder(sup.ord, [{ supplierItemId: p.milk.id, qty: 2 }]);
      const line = lineOf(order, p.milk);
      const refused = await refusal(() => receive(receiver, sup.ord, [{ supplierItemId: p.milk.id, orderLineId: line.id, qtyReceived: 2 }], { orderId: order.id }));
      must(refused && /temperature/i.test(refused), `Receiving milk with no temperature should be refused, but the app said: ${refused ?? "nothing"}.`);
      const receiptId = await receive(receiver, sup.ord, [{ supplierItemId: p.milk.id, orderLineId: line.id, qtyReceived: 2, temperatureF: 38 }], { orderId: order.id });
      const saved = await one<{ t: number }>(`select temperature_f::float8 as t from receipt_line where receipt_id = $1`, [receiptId]);
      must(saved?.t === 38, "The temperature was not saved on the delivery line.");
      must((await alerts("warm_delivery", "receipt_id", receiptId)).length === 0, "38F is cold enough, but a warm-delivery alert was raised.");
      return `Milk could not be received without a temperature ("${refused}"); at 38F it was accepted, the reading was kept on the delivery, and no alert was raised.`;
    });
    await check(G2, "Cold food accepted too warm raises an alert", async () => {
      const receiptId = await receive(receiver, sup.ord, [{ supplierItemId: p.milk.id, qtyReceived: 1, temperatureF: 47 }]);
      const raised = await alerts("warm_delivery", "receipt_id", receiptId);
      must(raised.length === 1 && Number(raised[0].payload.warmest_f) === 47, `One warm-delivery alert at 47F was expected, but found ${raised.length}.`);
      return "A case of milk was accepted at 47F (the limit is 41F): the delivery was saved and a \"Cold food arrived warm\" alert was raised showing 47F.";
    });
    await check(G2, "The same delivery sent twice from a phone is saved once", async () => {
      const clientId = randomUUID();
      const before = (await stock(p.cups)).onHand;
      const first = await receive(receiver, sup.ord, [{ supplierItemId: p.cups.id, qtyReceived: 1 }], { clientId });
      const second = await receive(receiver, sup.ord, [{ supplierItemId: p.cups.id, qtyReceived: 1 }], { clientId });
      const saved = (await sql<{ n: number }>(`select count(*)::int as n from receipt where client_id = $1`, [clientId]))[0].n;
      const after = (await stock(p.cups)).onHand;
      must(first === second && saved === 1, `The second send should return the first delivery, but ${saved} were saved.`);
      must(near(after - before, 1000), `Stock should rise once (by 1000), but it rose by ${after - before}.`);
      return "A delivery of 1 case of cups was submitted twice with the same phone id (a retry on a bad connection): one delivery was saved and stock rose once, by 1,000.";
    });
    await check(G2, "A person who is only a counter cannot receive a delivery", async () => {
      const before = (await sql<{ n: number }>(`select count(*)::int as n from receipt where location_id = $1`, [siteId]))[0].n;
      const refused = await refusal(() => receive(counter, sup.ord, [{ supplierItemId: p.cups.id, qtyReceived: 1 }]));
      const after = (await sql<{ n: number }>(`select count(*)::int as n from receipt where location_id = $1`, [siteId]))[0].n;
      must(refused && after === before, "A counter was able to save a delivery.");
      return "A counter tried to check in a case of cups: the database refused and no delivery was saved.";
    });
    await check(G2, "A delivery with no invoice after the waiting days raises a reminder", async () => {
      const receiptId = need(noOrderReceipt, "The delivery with no order");
      await q.query(`set session_replication_role = replica`); // a submitted delivery is frozen; this only moves its date back
      try {
        await q.query(`update receipt set received_at = received_at - make_interval(days => $2::int) where id = $1`, [receiptId, original.reminderDays + 1]);
      } finally {
        await q.query(`set session_replication_role = origin`);
      }
      await dueAlerts();
      const raised = await alerts("receipt_missing_invoice", "receipt_id", receiptId);
      must(raised.length === 1 && !raised[0].resolved, `One "delivery with no invoice" reminder was expected, but found ${raised.length}.`);
      return `A delivery with no invoice was dated ${original.reminderDays + 1} days back (the site waits ${original.reminderDays}): the alert check raised one "Delivery with no invoice" reminder naming the supplier.`;
    });

    // =====================================================================================
    // Invoices
    // =====================================================================================
    const G3 = "Invoices";
    await posting("auto_post_clean");

    const clean = once("The clean invoice that matches its delivery", async () => {
      await posting("auto_post_clean");
      const receiptId = await receive(receiver, sup.clean, [
        { supplierItemId: p.cleanKetchup.id, qtyReceived: 2 },
        { supplierItemId: p.cleanPickles.id, qtyReceived: 3 },
        { supplierItemId: p.cleanLids.id, qtyReceived: 1 },
      ]);
      const id = await arrive(
        bill(`${names.bilby} Inc.`, "CLEAN", [
          item("JUISDL1232", "KETCHUP 1 GAL", 2, "CS", 30),
          item("029431", "PICKLE CHIPS", 3, "CS", 20),
          item("BAZCN201", "CUP LIDS", 1, "CS", 40),
        ]),
      );
      return { id, receiptId, head: await invoice(id), lines: await invoiceLines(id) };
    });
    await check(G3, "A clean invoice matched by code posts by itself when the site auto-posts clean invoices", async () => {
      const c = await clean();
      must(c.head.supplierId === sup.clean, "The supplier was not recognised from the name printed on the invoice.");
      must(c.head.receiptId === c.receiptId, "The invoice was not tied to its delivery.");
      must(c.head.status === "posted", `The invoice should have posted itself, but it is "${c.head.status}" (${c.head.holdReason ?? "no reason given"}).`);
      return `A 3-line invoice for ${usd(c.head.total ?? 0)} arrived for a delivery that matched it exactly: the supplier was read from the invoice, every line matched by code, and it posted with nobody touching it.`;
    });
    for (const [index, product, printed, catalog, what] of [
      [0, p.cleanKetchup, "JUISDL1232", "JUI-SDL1232", "different punctuation"],
      [1, p.cleanPickles, "029431", "29431", "a leading zero"],
      [2, p.cleanLids, "BAZCN201", "ZCN201", "the supplier's own \"BA\" prefix"],
    ] as const) {
      await check(G3, `A code printed with ${what} still matches the catalog`, async () => {
        const c = await clean();
        must(c.lines[index]?.supplierItemId === product.id, `"${printed}" on the invoice should match "${catalog}" in the catalog, but the line was ${c.lines[index]?.supplierItemId ? "matched to another product" : "left unmatched"}.`);
        return `The invoice printed the code as "${printed}"; the catalog has "${catalog}"; the line was matched to the right product.`;
      });
    }
    await check(G3, "Billed equals received: the invoice posts with no credit", async () => {
      const c = await clean();
      const credits = await creditsFor(`c.invoice_line_id in (select id from invoice_line where invoice_id = $2)`, c.id);
      must(c.lines.every((l) => l.threeWay === "ok") && credits.length === 0, `Every line should compare as "ok" with no credit, but found ${c.lines.map((l) => l.threeWay).join(", ")} and ${credits.length} credits.`);
      return "Each line billed exactly what the door received (2, 3 and 1 cases): all three compared as OK and no credit was made.";
    });

    let relishInvoice: string | undefined;
    await check(G3, "A line that matches nothing holds the invoice for a person", async () => {
      relishInvoice = await arrive(bill(names.numbat, "RELISH-1", [item(null, "SCN house relish", 1, "CS", 20)]));
      const head = await invoice(relishInvoice);
      const [line] = await invoiceLines(relishInvoice);
      must(head.status === "held" && line.review && line.supplierItemId === null, `The invoice should be held with the line waiting for review, but it is "${head.status}".`);
      const raised = (await alerts("invoice_held", "invoice_id", relishInvoice)).filter((a) => !a.resolved);
      must(raised.length === 1, `One "invoice needs fixing" alert was expected, but found ${raised.length}.`);
      return `An invoice line with no code and an unknown name ("SCN house relish") arrived: the invoice was held ("${head.holdReason}"), the line is marked "${line.reason}", and one "Invoice needs fixing" alert was raised.`;
    });
    await check(G3, "A person's fix is saved, and the next invoice with the same line matches by itself", async () => {
      const id = need(relishInvoice, "The held invoice");
      const [line] = await invoiceLines(id);
      const status = await as(buyer, (c) => saveInvoiceLine(c, siteId, id, { id: line.id, lineType: "item", code: "", description: "SCN house relish", qty: 1, unit: "CS", unitPrice: 20, lineTotal: 20, supplierItemId: p.relish.id }));
      must(status === "ready", `After the fix the invoice should be ready, but it is "${status}".`);
      must((await alerts("invoice_held", "invoice_id", id)).every((a) => a.resolved), "The \"needs fixing\" alert stayed open after the fix.");
      const next = await arrive(bill(names.numbat, "RELISH-2", [item(null, "SCN house relish", 2, "CS", 20)]));
      const [again] = await invoiceLines(next);
      const head = await invoice(next);
      must(again.supplierItemId === p.relish.id && !again.review && head.status === "ready", `The second invoice's line should match by itself, but it is ${again.supplierItemId ? "matched elsewhere" : "unmatched"} and the invoice is "${head.status}".`);
      return "A buyer picked the right product for the unknown line once; the invoice became ready and its alert closed. A second invoice with the same wording matched that product with nobody touching it.";
    });
    await check(G3, "A line with no code matches by exact name and pack size", async () => {
      const id = await arrive(bill(names.numbat, "ROMAINE-12", [item(null, "scenario ROMAINE hearts", 1, "CS", 16, "12 ct")]));
      const [line] = await invoiceLines(id);
      must(line.supplierItemId === p.romaine12.id && line.converted === 12, `The line should match the 12-count product (12 each), but it ${line.supplierItemId ? `matched another product (${line.converted} each)` : "was left unmatched"}.`);
      return "The supplier sells romaine hearts in a 24-count and a 12-count case under the same name and no code; a line printed with the name and \"12 ct\" was matched to the 12-count case and counted as 12.";
    });
    await check(G3, "The same name with no pack size is not guessed: it goes to review", async () => {
      const id = await arrive(bill(names.numbat, "ROMAINE-QQ", [item(null, "Scenario romaine hearts", 2, "CS", 16)]));
      const head = await invoice(id);
      const [line] = await invoiceLines(id);
      must(head.status === "held" && line.supplierItemId === null && line.review, `Two products share the name, so the line should wait for a person, but the invoice is "${head.status}".`);
      return "A romaine line with no pack size could be either of two products, so the app matched neither and held the invoice for a person.";
    });
    await check(G3, "An invoice from a supplier that is not in the catalog is held", async () => {
      const id = await arrive(bill("Scenario Unlisted Zzyzx Trading", "UNKNOWN", [item("X-1", "Scenario mystery box", 1, "CS", 11)]));
      const head = await invoice(id);
      must(head.status === "held" && head.supplierId === null && /supplier/i.test(head.holdReason ?? ""), `The invoice should be held asking for the supplier, but it is "${head.status}" (${head.holdReason}).`);
      return `An invoice headed "Scenario Unlisted Zzyzx Trading" arrived: no supplier was guessed and the invoice is held ("${head.holdReason}").`;
    });
    await check(G3, "Totals that are off by more than 2 cents hold the invoice", async () => {
      const id = await arrive(bill(names.numbat, "TOTAL-OFF", [item("JUI-SDL1232", "Ketchup 1 gal", 2, "CS", 30)], { total: 60.05 }));
      const head = await invoice(id);
      must(head.status === "held" && /add up/i.test(head.holdReason ?? ""), `Lines of $60.00 against a total of $60.05 should hold the invoice, but it is "${head.status}".`);
      return `The lines add up to $60.00 but the invoice total says $60.05: the invoice is held ("${head.holdReason}").`;
    });
    await check(G3, "Totals within 2 cents pass", async () => {
      const id = await arrive(bill(names.numbat, "TOTAL-NEAR", [item("JUI-SDL1232", "Ketchup 1 gal", 2, "CS", 30)], { total: 60.02 }));
      const head = await invoice(id);
      must(head.status === "ready", `A 2-cent difference should pass, but the invoice is "${head.status}" (${head.holdReason}).`);
      return "The lines add up to $60.00 and the invoice total says $60.02 (rounding): the totals check passed and the invoice is ready for approval.";
    });
    await check(G3, "Fees, freight, deposits, tax and discounts are kept as their own lines and never matched to a product", async () => {
      const id = await arrive(
        bill(
          names.numbat,
          "FEES",
          [
            item("JUI-SDL1232", "Ketchup 1 gal", 1, "CS", 30),
            { type: "fee", description: "Fuel surcharge", line_total: 5 },
            { type: "freight", description: "Freight", line_total: 12 },
            { type: "deposit", description: "Crate deposit", line_total: 6 },
            { type: "tax", description: "Sales tax", line_total: 2.5 },
            { type: "discount", description: "Early payment discount", line_total: -3 },
          ],
          { tax: 2.5 },
        ),
      );
      const head = await invoice(id);
      const lines = await invoiceLines(id);
      const extras = lines.slice(1);
      must(lines.map((l) => l.type).join(",") === "item,fee,freight,deposit,tax,discount", `The six lines should keep their kinds, but they are ${lines.map((l) => l.type).join(", ")}.`);
      must(extras.every((l) => l.supplierItemId === null && !l.review), "A fee, tax or discount line was matched to a product or sent to review.");
      must(head.status === "ready" && near(head.total ?? 0, 52.5), `With the extras the total of $52.50 should add up, but the invoice is "${head.status}" (${head.holdReason}).`);
      return "An invoice with one product and a fuel fee, freight, a deposit, tax and a discount kept all six as separate lines; only the product was matched, and they add up to the $52.50 total.";
    });

    let firstCopy: string | undefined;
    let sameNumber: string | undefined;
    let sameDayTotal: string | undefined;
    await check(G3, "The same supplier and invoice number again is marked a duplicate", async () => {
      firstCopy = await arrive(bill(names.numbat, "DUP-1", [item("JUI-SDL1232", "Ketchup 1 gal", 3, "CS", 30)]));
      sameNumber = await arrive(bill(names.numbat, "DUP-1", [item("JUI-SDL1232", "Ketchup 1 gal", 4, "CS", 30)], { invoice_number: `scn ${w.run} dup 1` }));
      const head = await invoice(sameNumber);
      must((await invoice(firstCopy)).status === "ready", "The first copy should be ready.");
      must(head.status === "duplicate" && /already has invoice/i.test(head.holdReason ?? ""), `The second copy should be a duplicate, but it is "${head.status}".`);
      return `Invoice SCN-${w.run}-DUP-1 arrived, then arrived again typed as "scn ${w.run} dup 1" with a different total: the second was set aside as a duplicate ("${head.holdReason}").`;
    });
    await check(G3, "A different number with the same supplier, date and total is flagged as a possible duplicate", async () => {
      need(firstCopy, "The first invoice");
      sameDayTotal = await arrive(bill(names.numbat, "DUP-2", [item("JUI-SDL1232", "Ketchup 1 gal", 3, "CS", 30)]));
      const head = await invoice(sameDayTotal);
      must(head.status === "duplicate" && /same date and total/i.test(head.holdReason ?? ""), `The invoice should be a possible duplicate, but it is "${head.status}".`);
      return `A second invoice from the same supplier, same day, same $90.00 total but a new number was set aside ("${head.holdReason}").`;
    });
    await check(G3, "\"Keep anyway\" on a possible duplicate puts it back in the queue", async () => {
      const id = need(sameDayTotal, "The possible duplicate");
      const status = await as(buyer, (c) => keepPossibleDuplicate(c, siteId, id));
      must(status === "ready", `After "keep anyway" the invoice should be checked and ready, but it is "${status}".`);
      const stillDuplicate = await as(buyer, (c) => keepPossibleDuplicate(c, siteId, need(sameNumber, "The same-number duplicate")));
      must(stillDuplicate === "duplicate", `A true duplicate (same number) must stay a duplicate, but it became "${stillDuplicate}".`);
      return "A buyer said the same-day, same-total invoice really is a different one: it was checked again and is ready. Trying the same on the copy with the same invoice number left it a duplicate.";
    });
    await check(G3, "An invoice can be rejected, and is then closed to changes", async () => {
      const id = need(sameNumber, "The duplicate invoice");
      const done = await as(buyer, (c) => rejectInvoice(c, siteId, id));
      const head = await invoice(id);
      must(done && head.status === "rejected", `The invoice should be rejected, but it is "${head.status}".`);
      const refused = await refusal(() => as(buyer, (c) => saveInvoiceHeader(c, siteId, id, { supplierId: sup.inv, invoiceNumber: "SCN-CHANGED", invoiceDate: today, total: 1, receiptId: null })));
      must(refused, "A rejected invoice could still be edited.");
      return `A buyer rejected the duplicate copy: it is marked rejected and a later edit was refused ("${refused}").`;
    });
    await check(G3, "An emailed attachment that is not an invoice is left out", async () => {
      const inbox = original.inbox ?? `scenario-inbox-${w.run}@invoices.example.test`;
      if (!original.inbox) await q.query(`update location set invoice_inbox_email = $2 where id = $1`, [siteId, inbox]);
      const emailId = `scn_${w.run}_${Date.now()}`;
      const notAnInvoice: InvoiceRead = { is_invoice: false, supplier_name: null, supplier_address: null, supplier_phone: null, invoice_number: null, invoice_date: null, subtotal: null, tax: null, total: null, lines: [] };
      let result;
      try {
        result = await takeInEmail(
          { emailId, from: "Scenario Sender <sender@scenario.example.test>", subject: "Scenario: price list, not an invoice", to: [inbox] },
          {
            list: async () => [{ id: "att_1", filename: "scenario-price-list.pdf", contentType: "application/pdf", size: 24, downloadUrl: "https://files.example.test/scenario" }],
            download: async () => Buffer.from("%PDF-1.4 scenario price list"),
            read: async () => notAnInvoice,
            run: (fn) => fn(q), // the mail job runs with the server's own access, as it does live
          },
        );
      } catch (err) {
        throw new Error(`The email could not be taken in at all, so nobody would be told. takeInEmail failed while recording the paid read (claimRead writes ai_read.user_id, which is empty for the server's mail job): ${firstLine(err)}`);
      } finally {
        await q.query(`rollback`).catch(() => {});
        if (!original.inbox) await q.query(`update location set invoice_inbox_email = null where id = $1`, [siteId]);
      }
      const made = (await sql<{ n: number }>(`select count(*)::int as n from invoice where inbound_key like $1`, [`${emailId}:%`]))[0].n;
      must(result.made === 0 && result.skipped === 1 && made === 0, `The attachment should be skipped, but ${result.made} invoice(s) were made.`);
      return "A PDF that the reader says is not an invoice (a price list) was emailed to the site's invoice address: it was skipped and nothing was added to the invoice queue.";
    });

    const units = once("The invoice billed by the case, the dozen and the pound", async () => {
      const id = await arrive(
        bill(names.numbat, "UNITS", [
          item("JUI-SDL1232", "Ketchup 1 gal", 2, "CS", 30),
          item("EGG-15DZ", "Eggs large", 30, "DZ", 3),
          item("CHS-5", "Cheddar block", 10, "LB", 4),
        ]),
      );
      return { head: await invoice(id), lines: await invoiceLines(id) };
    });
    for (const [index, billed, expected, how] of [
      [0, "2 cases", 12, "a case holds 6, counted each"],
      [1, "30 dozen", 360, "counted each"],
      [2, "10 lb", 160, "counted in oz"],
    ] as const) {
      await check(G3, `A quantity billed as ${billed} is converted into the count unit`, async () => {
        const u = await units();
        const line = u.lines[index];
        must(line?.converted === expected && !line.review && !line.flagged, `${billed} should become ${expected}, but the app worked out ${line?.converted}${line?.flagged ? " and flagged the price" : ""}.`);
        return `The invoice billed ${billed} (${how}): the app recorded ${expected} in the item's own count unit and the price per pack still compared equal to the last price.`;
      });
    }
    await check(G3, "A unit the app does not understand holds the line instead of guessing", async () => {
      const id = await arrive(bill(names.numbat, "UNIT-BAD", [item("JUI-SDL1232", "Ketchup 1 gal", 1, "PALLET", 31)]));
      const head = await invoice(id);
      const [line] = await invoiceLines(id);
      must(head.status === "held" && line.review && /unit/i.test(line.reason ?? ""), `A line billed by the "PALLET" should wait for a person, but the invoice is "${head.status}".`);
      return `A line billed by the "PALLET" was matched to its product but not converted: the invoice is held with "${line.reason}".`;
    });

    const jump = once("The invoice with a price jump", async () => {
      await posting("auto_post_clean");
      const id = await arrive(bill(names.numbat, "PRICE", [item("OIL-35", "Fryer oil", 1, "CS", 46), item("SLT-1", "Kosher salt", 1, "CS", 10.5)]));
      const before = { head: await invoice(id), lines: await invoiceLines(id) };
      const refusedForBuyer = await refusal(() => as(buyer, (c) => postInvoice(c, siteId, id)));
      await as(manager, (c) => postInvoice(c, siteId, id));
      return { id, before, refusedForBuyer, after: await invoice(id), raised: await alerts("price_jump", "invoice_id", id) };
    });
    await check(G3, "A price jump above the threshold is flagged and raises an alert when posted", async () => {
      const j = await jump();
      const oil = j.before.lines[0];
      must(oil.flagged && oil.pct === 15, `Oil going from $40 to $46 (+15%) should be flagged, but the app has ${oil.pct}% and flagged = ${oil.flagged}.`);
      must(j.before.head.status === "ready" && j.before.head.needsApproval, "A flagged invoice should wait for a manager.");
      must(j.after.status === "posted", `The manager's posting did not go through (the invoice is "${j.after.status}").`);
      const forOil = j.raised.filter((a) => a.payload.supplier_item_id === p.oil.id);
      must(forOil.length === 1, `One price-jump alert for the oil was expected, but found ${forOil.length}.`);
      return "Fryer oil was billed at $46.00 against a last price of $40.00 (+15%, over the 10% limit): the line was flagged, the invoice waited for a manager, and posting it raised one \"Price jump\" alert.";
    });
    await check(G3, "A price move below the threshold is not flagged", async () => {
      const j = await jump();
      const salt = j.before.lines[1];
      must(!salt.flagged && salt.pct === 5, `Salt going from $10.00 to $10.50 (+5%) should not be flagged, but the app has ${salt.pct}% and flagged = ${salt.flagged}.`);
      must(j.raised.every((a) => a.payload.supplier_item_id !== p.salt.id), "A price-jump alert was raised for the salt.");
      return "On the same invoice salt went from $10.00 to $10.50 (+5%, under the 10% limit): the change was recorded but not flagged and no alert was raised.";
    });
    await check(G3, "A buyer cannot post an invoice that needs approval; a manager can", async () => {
      const j = await jump();
      must(j.refusedForBuyer, "The buyer was able to post an invoice that needed a manager.");
      must(j.after.status === "posted", "The manager could not post it.");
      return `The buyer tried to post the flagged invoice and was refused ("${j.refusedForBuyer}"); a manager then posted it.`;
    });
    await check(G3, "Posting updates the price history and the last price", async () => {
      const j = await jump();
      const history = await sql<{ productId: string; price: number }>(
        `select ph.supplier_item_id as "productId", ph.price::float8 as price from price_history ph join invoice_line il on il.id = ph.invoice_line_id where il.invoice_id = $1 and ph.source = 'invoice'`,
        [j.id],
      );
      const oil = await price(p.oil);
      const salt = await price(p.salt);
      must(oil === 46 && salt === 10.5, `The last prices should now be $46.00 and $10.50, but they are ${oil} and ${salt}.`);
      must(history.length === 2 && history.some((h) => h.productId === p.oil.id && h.price === 46), `Two new price-history rows were expected from the invoice, but found ${history.length}.`);
      return "After posting, the oil's last price is $46.00 and the salt's $10.50, and each has a new line in its price history tied to this invoice (the old prices stay in the history).";
    });
    await check(G3, "An older invoice posted late does not overwrite a newer price", async () => {
      await jump();
      const older = need(await one<{ d: string }>(`select to_char(current_date - 5, 'YYYY-MM-DD') as d`), "The date").d;
      const id = await arrive(bill(names.numbat, "PRICE-OLD", [item("OIL-35", "Fryer oil", 1, "CS", 42)], { invoice_date: older }));
      if ((await invoice(id)).status !== "posted") await as(manager, (c) => postInvoice(c, siteId, id));
      const oil = await price(p.oil);
      const kept = await one(`select 1 from price_history where supplier_item_id = $1 and price = 42 and effective_date = $2::date`, [p.oil.id, older]);
      must((await invoice(id)).status === "posted", "The older invoice did not post.");
      must(oil === 46, `The current price should stay $46.00, but it is now ${oil}.`);
      must(kept, "The older price is missing from the price history.");
      return "An invoice dated 5 days earlier, with oil at $42.00, was posted after the $46.00 one: $42.00 went into the price history on its own date, and the current price stayed $46.00.";
    });
    await check(G3, "A posted invoice cannot be edited", async () => {
      const j = await jump();
      const [line] = await invoiceLines(j.id);
      const viaApp = await refusal(() => as(manager, (c) => saveInvoiceLine(c, siteId, j.id, { id: line.id, lineType: "item", code: "OIL-35", description: "Fryer oil", qty: 1, unit: "CS", unitPrice: 1, lineTotal: 1 })));
      const direct = await refusal(() => as(manager, (c) => c.query(`update invoice set total = 1 where id = $1`, [j.id])));
      const rejected = await as(manager, (c) => rejectInvoice(c, siteId, j.id));
      const head = await invoice(j.id);
      must(viaApp && direct && !rejected && near(head.total ?? 0, 56.5) && head.status === "posted", "A posted invoice was changed.");
      return `A manager tried to change a line on the posted invoice ("${viaApp}"), to change its total directly in the database ("${direct}") and to reject it: all three were refused and the invoice is unchanged.`;
    });

    const threeWay = once("The invoice billed against a delivery with problems", async () => {
      await posting("auto_post_clean");
      const receiptId = await receive(receiver, sup.three, [
        { supplierItemId: p.threeKetchup.id, qtyReceived: 2 },
        { supplierItemId: p.threePickles.id, qtyReceived: 4 },
        { supplierItemId: p.threeRelish.id, qtyReceived: 2, problem: "refused", note: "Scenario: lids popped, sent back" },
      ]);
      const refusedLine = need(await one<{ id: string }>(`select id from receipt_line where receipt_id = $1 and supplier_item_id = $2`, [receiptId, p.threeRelish.id]), "The refused delivery line").id;
      const id = await arrive(
        bill(names.dingo, "THREE-WAY", [
          item("D-KET", "Ketchup 1 gal", 2, "CS", 30),
          item("D-PKL", "Pickle chips", 5, "CS", 20),
          item("D-LID", "Cup lids", 1, "CS", 40),
          item("D-REL", "Sweet relish", 2, "CS", 20),
        ]),
      );
      const before = { head: await invoice(id), lines: await invoiceLines(id) };
      const refusedForBuyer = await refusal(() => as(buyer, (c) => postInvoice(c, siteId, id)));
      await as(manager, (c) => postInvoice(c, siteId, id));
      return { id, receiptId, refusedLine, before, refusedForBuyer, after: await invoice(id) };
    });
    await check(G3, "Billed more than received: a credit is made for the difference", async () => {
      const t = await threeWay();
      const line = t.before.lines[1];
      must(t.before.head.receiptId === t.receiptId, "The invoice was not tied to its delivery.");
      must(line.threeWay === "billed_more_than_received" && line.creditQty === 1, `5 cases billed against 4 received should leave 1 to credit, but the app has "${line.threeWay}" and ${line.creditQty}.`);
      must(t.after.status === "posted", `The invoice did not post (it is "${t.after.status}").`);
      const credits = await creditsFor(`c.invoice_line_id = $2`, line.id);
      must(credits.length === 1 && credits[0].qty === 1 && near(credits[0].amount ?? 0, 20) && credits[0].reason === "billed_not_received", `One $20.00 credit for 1 case was expected, but found ${credits.length} (${credits[0]?.amount}).`);
      return "5 cases of pickles were billed but the door received 4: the line was flagged, and when a manager posted the invoice a $20.00 credit for the 1 missing case was opened.";
    });
    await check(G3, "Billed but not received at all: a credit is made for the whole line", async () => {
      const t = await threeWay();
      const line = t.before.lines[2];
      must(line.threeWay === "billed_not_received" && line.creditQty === 1, `Lids billed but never delivered should be "billed not received", but the app has "${line.threeWay}".`);
      const credits = await creditsFor(`c.invoice_line_id = $2`, line.id);
      must(credits.length === 1 && near(credits[0].amount ?? 0, 40), `One $40.00 credit was expected, but found ${credits.length} (${credits[0]?.amount}).`);
      must(t.before.lines[0].threeWay === "ok", "The line that was delivered in full should compare as OK.");
      return "A case of lids was on the invoice but not on the delivery: posting opened a $40.00 credit for it, while the ketchup that arrived in full needed nothing.";
    });
    await check(G3, "A refused line that is later billed ends up with exactly one credit, not two", async () => {
      const t = await threeWay();
      const line = t.before.lines[3];
      const credits = await creditsFor(`(c.receipt_line_id = $2 or c.invoice_line_id = '${line.id}')`, t.refusedLine);
      must(line.threeWay === "billed_not_received" && line.creditQty === 2, `The refused relish should count as billed and not received, but the app has "${line.threeWay}".`);
      must(credits.length === 1, `Exactly one credit was expected for the refused relish, but there are ${credits.length}.`);
      must(credits[0].invoiceLineId === line.id && credits[0].receiptLineId === t.refusedLine && near(credits[0].amount ?? 0, 40), "The door's credit was not tied to the invoice line at the billed amount.");
      return "2 cases of relish were refused at the door (a $40.00 credit was opened there) and the supplier billed them anyway: posting tied the invoice line to the door's credit, so there is one $40.00 credit, not two.";
    });
    await check(G3, "An invoice with delivery differences waits for a manager", async () => {
      const t = await threeWay();
      must(t.before.head.status === "ready" && t.before.head.needsApproval, `The invoice should be ready but waiting for approval, and it was "${t.before.head.status}".`);
      must(t.refusedForBuyer, "The buyer was able to post it.");
      return `Even with auto-posting on, the invoice with delivery differences did not post itself; the buyer's attempt was refused ("${t.refusedForBuyer}") and a manager posted it.`;
    });

    await check(G3, "A new product added from an invoice line starts as \"not reviewed\"", async () => {
      const name = `${P} Truffle Mayo`;
      const id = await arrive(bill(names.numbat, "NEW-ITEM", [item("NEW-77", "Scenario truffle mayo 1 gal", 1, "CS", 28, "4 x 1 GAL")]));
      const held = await invoice(id);
      const existing = await one(`select 1 from item where location_id = $1 and name = $2`, [siteId, name]);
      must(held.status === "held" && !existing, "A line for an unknown product should hold the invoice and create nothing by itself.");
      const view = need(await as(buyer, (c) => getInvoice(c, siteId, id)), "The invoice screen");
      const suggestions = view.lines[0].suggestions.length;
      const status = await as(buyer, (c) => addProductFromLine(c, siteId, id, view.lines[0].id, { name, costGroup: "food", unit: "each", unitsPerPack: 4 }));
      const made = await one<{ reviewed: boolean; code: string | null; per: number }>(
        `select i.reviewed, si.supplier_code as code, si.units_per_pack::float8 as per from item i join supplier_item si on si.item_id = i.id where i.location_id = $1 and i.name = $2`,
        [siteId, name],
      );
      must(made && made.reviewed === false && made.code === "NEW-77" && made.per === 4, "The new item should exist, unreviewed, with the supplier's code and pack of 4.");
      must(status === "ready", `After adding the product the invoice should be ready, but it is "${status}".`);
      return `A line for a product not in the catalog held the invoice and created nothing; the screen offered ${suggestions} look-alike product(s) first. When the buyer added it as a new item, it was created with the supplier's code, matched to the line, and marked "not reviewed".`;
    });

    await check(G3, "Posting setting \"approve all\": even a clean invoice waits for a manager", async () => {
      await posting("approve_all");
      try {
        await receive(receiver, sup.mode, [{ supplierItemId: p.modeKetchup.id, qtyReceived: 1 }]);
        const id = await arrive(bill(names.kookaburra, "MODE-ALL", [item("K-KET", "Ketchup 1 gal", 1, "CS", 30)]));
        const head = await invoice(id);
        must(head.status === "ready" && head.needsApproval, `A clean invoice should wait for approval, but it is "${head.status}".`);
        const refused = await refusal(() => as(buyer, (c) => postInvoice(c, siteId, id)));
        must(refused, "The buyer was able to post it.");
        await as(manager, (c) => postInvoice(c, siteId, id));
        must((await invoice(id)).status === "posted", "The manager could not post it.");
        return "With the site set to approve every invoice, a clean $30.00 invoice that matched its delivery did not post itself; the buyer could not post it and a manager did.";
      } finally {
        await posting("auto_post_clean");
      }
    });
    await check(G3, "Posting setting \"approve above an amount\": a clean invoice below the amount posts by itself", async () => {
      await posting("approve_above_amount", 100);
      try {
        await receive(receiver, sup.mode, [{ supplierItemId: p.modeKetchup.id, qtyReceived: 2 }]);
        const id = await arrive(bill(names.kookaburra, "MODE-BELOW", [item("K-KET", "Ketchup 1 gal", 2, "CS", 30)]));
        const head = await invoice(id);
        must(head.status === "posted", `A clean $60.00 invoice under the $100.00 limit should post itself, but it is "${head.status}" (${head.holdReason ?? "no reason"}).`);
        return "With the limit at $100.00, a clean $60.00 invoice posted by itself.";
      } finally {
        await posting("auto_post_clean");
      }
    });
    await check(G3, "Posting setting \"approve above an amount\": a clean invoice above the amount waits for a manager", async () => {
      await posting("approve_above_amount", 100);
      try {
        await receive(receiver, sup.mode, [{ supplierItemId: p.modeKetchup.id, qtyReceived: 5 }]);
        const id = await arrive(bill(names.kookaburra, "MODE-ABOVE", [item("K-KET", "Ketchup 1 gal", 5, "CS", 30)]));
        const head = await invoice(id);
        must(head.status === "ready" && head.needsApproval, `A clean $150.00 invoice over the $100.00 limit should wait, but it is "${head.status}".`);
        must(await refusal(() => as(buyer, (c) => postInvoice(c, siteId, id))), "The buyer was able to post it.");
        await as(manager, (c) => postInvoice(c, siteId, id));
        must((await invoice(id)).status === "posted", "The manager could not post it.");
        return "With the limit at $100.00, a clean $150.00 invoice waited; the buyer could not post it and a manager did.";
      } finally {
        await posting("auto_post_clean");
      }
    });

    await check(G3, "Invoice search finds an invoice by supplier", async () => {
      const byName = await as(buyer, (c) => listInvoices(c, siteId, { search: "kookaburra" }));
      const counts = await as(buyer, (c) => countInvoices(c, siteId, { supplierId: sup.mode }));
      const posted = await as(buyer, (c) => listInvoices(c, siteId, { supplierId: sup.mode, view: "posted" }));
      must(byName.filter((i) => i.supplierName === names.kookaburra).length === 3, `Searching the supplier's name should list its 3 invoices, but ${byName.filter((i) => i.supplierName === names.kookaburra).length} came back.`);
      must(counts.matching === 3 && near(counts.total, 240) && posted.length === 3, `Filtering by the supplier should give 3 invoices worth $240.00, but gave ${counts.matching} worth ${usd(counts.total)}.`);
      return `Typing part of the supplier's name ("kookaburra") listed its 3 invoices; the supplier filter counted the same 3, worth $240.00 in all, all in the Posted view.`;
    });
    await check(G3, "Invoice search finds an invoice by number, by product and by amount", async () => {
      const number = `SCN-${w.run}-MODE-ABOVE`;
      const byNumber = await as(buyer, (c) => listInvoices(c, siteId, number));
      must(byNumber.length === 1 && byNumber[0].invoiceNumber === number, `Searching "${number}" should find exactly that invoice, but found ${byNumber.length}.`);
      const byProduct = await as(buyer, (c) => listInvoices(c, siteId, { search: "truffle mayo" }));
      must(byProduct.some((i) => i.invoiceNumber === `SCN-${w.run}-NEW-ITEM`), "Searching a product name on a line did not find its invoice.");
      const byAmount = await as(buyer, (c) => listInvoices(c, siteId, { search: "52.50" }));
      must(byAmount.some((i) => i.invoiceNumber === `SCN-${w.run}-FEES`), "Searching the amount 52.50 did not find the $52.50 invoice.");
      const setAside = await as(buyer, (c) => listInvoices(c, siteId, { supplierId: sup.inv, view: "set_aside" }));
      must(setAside.some((i) => i.status === "rejected"), "The rejected invoice is not in the Set aside view.");
      return `Searching the number "${number}" found that one invoice; "truffle mayo" found the invoice with that product on a line; "52.50" found the $52.50 invoice; and the rejected copy is in the Set aside view.`;
    });

    // =====================================================================================
    // Credits
    // =====================================================================================
    const G4 = "Credits";
    let manualCredit: string | undefined;
    await check(G4, "A credit can be added by hand", async () => {
      manualCredit = await as(buyer, (c) => addCredit(c, siteId, { supplierId: sup.ord, reason: "damaged", amount: 12.5, qty: 1, note: "Scenario: one crushed case of buns" }));
      const listed = (await as(buyer, (c) => listCredits(c, siteId))).find((c) => c.id === manualCredit);
      must(listed && listed.status === "open" && listed.amount === 12.5 && listed.reason === "damaged", "The credit is not on the credits list as an open $12.50 credit.");
      const noNote = await refusal(() => as(buyer, (c) => addCredit(c, siteId, { supplierId: sup.ord, reason: "damaged", amount: 5, note: " " })));
      must(noNote, "A credit with no note was accepted.");
      return `A buyer added a $12.50 credit for a damaged case with a note: it is on the credits list as open. The same credit with no note was refused ("${noNote}").`;
    });
    await check(G4, "A receiver cannot add a credit", async () => {
      const refused = await refusal(() => as(receiver, (c) => addCredit(c, siteId, { supplierId: sup.ord, reason: "damaged", amount: 9.99, note: "Scenario: should not be saved" })));
      const saved = await one(`select 1 from credit where location_id = $1 and note = 'Scenario: should not be saved'`, [siteId]);
      must(refused && !saved, "A receiver was able to add a credit.");
      return "A receiver (who does not handle money) tried to add a credit: the database refused and nothing was saved.";
    });
    await check(G4, "A credit's status can be changed", async () => {
      const id = need(manualCredit, "The credit");
      const status = async () => (await one<{ status: string }>(`select status::text as status from credit where id = $1`, [id]))?.status;
      must((await as(buyer, (c) => setCreditStatus(c, siteId, id, "requested"))) && (await status()) === "requested", "The credit could not be marked as requested.");
      must((await as(buyer, (c) => setCreditStatus(c, siteId, id, "received"))) && (await status()) === "received", "The credit could not be marked as received.");
      must(!(await as(buyer, (c) => setCreditStatus(c, siteId, id, "paid"))) && (await status()) === "received", "A made-up status was accepted.");
      must(!(await as(receiver, (c) => setCreditStatus(c, siteId, id, "void"))) && (await status()) === "received", "A receiver changed a credit.");
      return "The buyer moved the credit from open to requested to received; a status that does not exist was refused, and a receiver could not change it.";
    });

    // =====================================================================================
    // Counts
    // =====================================================================================
    const G5 = "Counts";
    const shelf = w.areas.count;
    let firstCount: { id: string; clientId: string } | undefined;

    await check(G5, "The count sheet follows the area's walk order", async () => {
      const names0 = (await as(counter, (c) => getCountSheet(c, siteId, shelf))).map((i) => i.name.replace(`${P} Count `, ""));
      must(names0.join(", ") === "Apples, Bananas, Cherries", `A new area should list items by name, but the sheet shows ${names0.join(", ")}.`);
      const saved = await as(manager, (c) => saveWalkOrder(c, siteId, shelf, [{ itemId: it.cherries, position: 1 }, { itemId: it.apples, position: 2 }, { itemId: it.bananas, position: 3 }]));
      const names1 = (await as(counter, (c) => getCountSheet(c, siteId, shelf))).map((i) => i.name.replace(`${P} Count `, ""));
      must(saved && names1.join(", ") === "Cherries, Apples, Bananas", `After the walk order was set the sheet should read Cherries, Apples, Bananas, but it shows ${names1.join(", ")}.`);
      const byCounter = await as(counter, (c) => saveWalkOrder(c, siteId, shelf, [{ itemId: it.bananas, position: 1 }]));
      must(!byCounter, "A counter was able to change the walk order.");
      return "A manager set the shelf's walk order to Cherries, Apples, Bananas: the counter's sheet lists them in that order (it was alphabetical before), and the counter could not change it.";
    });
    await check(G5, "A count in mixed units (cases + each) is converted", async () => {
      const clientId = randomUUID();
      const saved = await count(counter, shelf, [{ itemId: it.apples, qty: { each: 10 } }, { itemId: it.bananas, qty: { each: 5 } }, { itemId: it.cherries, qty: { case: 2, each: 7 } }], { clientId });
      firstCount = { id: saved.id, clientId };
      const line = await one<{ base: number; by: Record<string, number> }>(`select qty_base::float8 as base, qty_by_unit as by from stock_count_line where stock_count_id = $1 and item_id = $2`, [saved.id, it.cherries]);
      const listed = (await listItemsPage(q, siteId, { search: `${P} Count Cherries` })).items.find((i) => i.id === it.cherries);
      must(saved.lines === 3 && line?.base === 31, `2 cases of 12 plus 7 should be 31, but the app saved ${line?.base}.`);
      must(listed?.onHand === 31, `The Items list should show 31 on hand, but it shows ${listed?.onHand}.`);
      return "A counter (who holds no other role) counted cherries as 2 cases + 7 each, with a case holding 12: the count was saved as 31, keeps what was typed, and the Items list shows 31 on hand.";
    });
    await check(G5, "The same count sent twice from a phone is saved once", async () => {
      const first = need(firstCount, "The first count");
      const again = await count(counter, shelf, [{ itemId: it.apples, qty: { each: 99 } }], { clientId: first.clientId });
      const saved = (await sql<{ n: number }>(`select count(*)::int as n from stock_count where client_id = $1`, [first.clientId]))[0].n;
      const apples = await one<{ base: number }>(`select qty_base::float8 as base from stock_count_line where stock_count_id = $1 and item_id = $2`, [first.id, it.apples]);
      must(again.id === first.id && saved === 1 && apples?.base === 10, `The resend should return the first count unchanged, but ${saved} counts were saved.`);
      return "The phone sent the same count again (same phone id): the app answered with the count it already had, kept one copy, and the amounts did not change.";
    });
    await check(G5, "A count far above what can be there asks for a recount", async () => {
      need(firstCount, "The first count");
      const gaps = await as(counter, (c) => findCountGaps(c, siteId, shelf, [{ itemId: it.apples, qty: { each: 50 } }, { itemId: it.bananas, qty: { each: 5 } }]));
      must(gaps.length === 1 && gaps[0].itemId === it.apples && gaps[0].expected === 10 && gaps[0].counted === 50, `Only the apples (50 against 10) should be queried, but the app queried ${gaps.length} item(s).`);
      const fine = await as(counter, (c) => findCountGaps(c, siteId, shelf, [{ itemId: it.apples, qty: { each: 9 } }]));
      must(fine.length === 0, "A count below the last one should not be queried.");
      return "Apples were last counted at 10 with nothing delivered since; entering 50 made the app ask for a recount of the apples only (expected 10), while entering 9 passed.";
    });
    await check(G5, "Deliveries since the last count are allowed for in the check", async () => {
      need(firstCount, "The first count");
      await receive(receiver, sup.alt, [{ supplierItemId: p.apples.id, qtyReceived: 1 }]);
      const fine = await as(counter, (c) => findCountGaps(c, siteId, shelf, [{ itemId: it.apples, qty: { each: 20 } }]));
      const gap = await as(counter, (c) => findCountGaps(c, siteId, shelf, [{ itemId: it.apples, qty: { each: 30 } }]));
      must(fine.length === 0 && gap.length === 1 && gap[0].expected === 20, `After a delivery of 10 the expected stock should be 20, but the app expects ${gap[0]?.expected}.`);
      return "A pack of 10 apples was delivered after the count of 10: counting 20 now passes, and counting 30 is queried against an expected 20.";
    });
    await check(G5, "A count that is still too high after the recount is saved and flagged for the manager", async () => {
      need(firstCount, "The first count");
      const saved = await count(counter, shelf, [{ itemId: it.apples, qty: { each: 50 } }], { recounted: [it.apples] });
      const line = await one<{ recounted: boolean; expected: number }>(`select recounted, expected_qty_base::float8 as expected from stock_count_line where stock_count_id = $1 and item_id = $2`, [saved.id, it.apples]);
      const raised = await alerts("count_gap", "stock_count_id", saved.id);
      must(line?.recounted && line.expected === 20, "The count line should be marked as recounted with an expected amount of 20.");
      must(raised.length === 1 && raised[0].payload.item_id === it.apples, `One "count does not match" alert was expected, but found ${raised.length}.`);
      return "The counter recounted and still entered 50 apples against an expected 20: the count was saved as entered, marked as recounted, and a \"Count does not match\" alert was raised for the manager.";
    });
    let missedAlert: string | undefined;
    await check(G5, "A missed count raises an alert", async () => {
      const saved = await count(counter, w.areas.missed, [{ itemId: it.missed, qty: { each: 6 } }]);
      await q.query(`update stock_count set count_date = count_date - 3, submitted_at = submitted_at - interval '3 days' where id = $1`, [saved.id]);
      await dueAlerts();
      const raised = (await alerts("missed_count", "area_id", w.areas.missed)).filter((a) => !a.resolved);
      must(raised.length === 1, `One "missed count" alert for the shelf was expected, but found ${raised.length}.`);
      missedAlert = raised[0].id;
      return `A shelf was last counted 3 days ago and not yesterday: the alert check raised one "Missed count" alert for "${String(raised[0].payload.area_name)}".`;
    });
    await check(G5, "The missed-count alert closes when the area is counted again", async () => {
      const id = need(missedAlert, "The missed-count alert");
      await count(counter, w.areas.missed, [{ itemId: it.missed, qty: { each: 5 } }]);
      await dueAlerts();
      const row = await one<{ resolved: boolean }>(`select (resolved_at is not null) as resolved from alert where id = $1`, [id]);
      must(row?.resolved, "The alert stayed open after the shelf was counted.");
      return "The counter counted the missed shelf today and the alert check closed its \"Missed count\" alert by itself.";
    });
    await check(G5, "A person who is only a counter can count but cannot place an order", async () => {
      need(firstCount, "The counter's count");
      const before = (await sql<{ n: number }>(`select count(*)::int as n from purchase_order where location_id = $1`, [siteId]))[0].n;
      const refused = await refusal(() => placeOrder(counter, sup.ord, [{ supplierItemId: p.cups.id, qty: 1 }]));
      const after = (await sql<{ n: number }>(`select count(*)::int as n from purchase_order where location_id = $1`, [siteId]))[0].n;
      must(refused && after === before, "A counter was able to place an order.");
      const receiverCount = await refusal(() => count(receiver, shelf, [{ itemId: it.bananas, qty: { each: 1 } }]));
      must(receiverCount, "A receiver was able to save a count.");
      return "The counter's counts above were saved, but the same person's attempt to place an order was refused by the database and no order was made; likewise a receiver could not save a count.";
    });

    // =====================================================================================
    // Catalog import
    // =====================================================================================
    const G6 = "Catalog import";
    const header = "Item,Cost group,Count unit,Par,Supplier,Supplier code,Supplier description,Units per pack,Price,Storage area,On hand";
    const parse = (rows: string[]) => {
      const parsed = parseCatalogImport([header, ...rows].join("\n"));
      must(parsed.problems.length === 0, `The spreadsheet was not accepted: ${parsed.problems[0]?.message}`);
      return parsed.rows;
    };
    const emu = `${P} Import Emu`;
    const basic = [
      `${P} Import Pickle Chips,food,EA,10,${emu},IMP-001,Scenario pickle chips 1 gal,4,22.00,,`,
      `${P} Import Rice,food,lbs,50,${emu},IMP-002,Scenario jasmine rice 50 lb,50,31.00,,`,
      `${P} Import Foil,supplies,cs,,${emu},IMP-003,Scenario foil roll,1,18.00,,`,
    ];
    const importedItems = (like: string) =>
      sql<{ name: string; unit: string; reviewed: boolean; products: number }>(
        `select i.name, (select u.unit from item_unit u where u.item_id = i.id and u.position = 1) as unit, i.reviewed,
                (select count(*)::int from supplier_item si where si.item_id = i.id) as products
         from item i where i.location_id = $1 and i.name like $2 order by i.name`,
        [siteId, like],
      );

    await check(G6, "A spreadsheet's unit names (EA, lbs, cs) are tidied to the site's own before import", async () => {
      const rows = parse(basic);
      must(rows.map((r) => r.unit).join(",") === "each,lb,case", `EA, lbs and cs should read as each, lb and case, but were read as ${rows.map((r) => r.unit).join(", ")}.`);
      const summary = await as(buyer, (c) => importCatalog(c, siteId, rows));
      must(summary.itemsAdded === 3 && summary.suppliersAdded === 1 && summary.productsAdded === 3 && !summary.unitsAdded, `3 items, 1 supplier and 3 products should be added, but the app reports ${summary.itemsAdded}, ${summary.suppliersAdded} and ${summary.productsAdded}.`);
      const saved = await importedItems(`${P} Import %`);
      must(saved.map((s) => s.unit).join(",") === "case,each,lb" && saved.every((s) => !s.reviewed && s.products === 1), "The imported items do not have the tidied units, or are not marked \"not reviewed\".");
      return "A 3-row spreadsheet using EA, lbs and cs was imported by a buyer: 3 items, 1 supplier and 3 priced products were added, counted in each, lb and case, all marked \"not reviewed\".";
    });
    await check(G6, "Importing the same rows twice creates no doubles", async () => {
      const summary = await as(buyer, (c) => importCatalog(c, siteId, parse(basic)));
      const saved = await importedItems(`${P} Import %`);
      const suppliers = (await sql<{ n: number }>(`select count(*)::int as n from supplier where location_id = $1 and name = $2`, [siteId, emu]))[0].n;
      const prices = (await sql<{ n: number }>(`select count(*)::int as n from price_history ph join supplier_item si on si.id = ph.supplier_item_id join supplier s on s.id = si.supplier_id where s.location_id = $1 and s.name = $2`, [siteId, emu]))[0].n;
      must(summary.itemsAdded === 0 && summary.itemsKept === 3 && summary.productsAdded === 0 && summary.productsUpdated === 3, `The second import should add nothing, but the app reports ${summary.itemsAdded} items and ${summary.productsAdded} products added.`);
      must(saved.length === 3 && saved.every((s) => s.products === 1) && suppliers === 1 && prices === 3, "The second import left doubles behind.");
      return "The same 3 rows were imported again: nothing was added (3 items kept, 3 products found and left as they were), and with unchanged prices the price history did not grow.";
    });
    const tub = `scn-tub${w.run === 1 ? "" : w.run}`;
    const tubRow = [`${P} Import Tub Sauce,food,${tub},,,,,,,,`];
    await check(G6, "A unit that is not on the site's list is refused for someone who is not an admin", async () => {
      const refused = await refusal(() => as(buyer, (c) => importCatalog(c, siteId, parse(tubRow))));
      const saved = await importedItems(`${P} Import Tub Sauce`);
      must(refused && /count unit/i.test(refused) && saved.length === 0, `A buyer's import with the new unit "${tub}" should be refused whole, but ${saved.length} item(s) were saved.`);
      return `A buyer imported a row counted in "${tub}", a unit the site does not have: the whole import was refused and nothing was saved ("${refused}").`;
    });
    await check(G6, "The same import by an admin adds the new unit to the site's list", async () => {
      const summary = await as(adminId, (c) => importCatalog(c, siteId, parse(tubRow)));
      const site = await one<{ units: string[] }>(`select count_units as units from location where id = $1`, [siteId]);
      const saved = await importedItems(`${P} Import Tub Sauce`);
      must(summary.unitsAdded?.join(",") === tub && site?.units.includes(tub) && saved[0]?.unit === tub, `The unit "${tub}" should be added to the site and used by the item, but the app reports ${summary.unitsAdded?.join(", ") ?? "no units added"}.`);
      return `An admin imported the same row: "${tub}" was added to the site's list of count units and the item was created counted in it.`;
    });
    await check(G6, "A supplier code already used by another item is imported without the code, with a note", async () => {
      const summary = await as(buyer, (c) => importCatalog(c, siteId, parse([`${P} Import Sweet Relish,food,each,,${emu},IMP-001,Scenario sweet relish 1 gal,4,19.00,,`])));
      const made = await one<{ code: string | null }>(`select si.supplier_code as code from supplier_item si join item i on i.id = si.item_id where i.location_id = $1 and i.name = $2`, [siteId, `${P} Import Sweet Relish`]);
      const owner = await one<{ name: string }>(`select i.name from supplier_item si join item i on i.id = si.item_id join supplier s on s.id = si.supplier_id where s.name = $2 and s.location_id = $1 and si.supplier_code = 'IMP-001'`, [siteId, emu]);
      must(summary.productsAdded === 1 && summary.notes?.length === 1 && /IMP-001/.test(summary.notes[0]), `The row should come in with one note about the code, but the app gave ${summary.notes?.length ?? 0} note(s).`);
      must(made && made.code === null && owner?.name === `${P} Import Pickle Chips`, "The second item took the code, or the code moved away from its first owner.");
      return `A row for a different item used code IMP-001, which already belongs to the pickle chips: the item and product were imported without the code, the code stayed where it was, and the import said so ("${summary.notes[0]}").`;
    });
    const shelfName = `${P} Import Shelf`;
    const placed = (onHand: [number, number]) => [
      `${P} Import Beans,food,each,,,,,,,${shelfName},${onHand[0]}`,
      `${P} Import Oats,food,each,,,,,,,${shelfName},${onHand[1]}`,
      `${P} Import Tea,beverage,each,,,,,,,${P} Dry Store,`,
    ];
    const openingLines = () =>
      sql<{ name: string; qty: number }>(
        `select i.name, l.qty_base::float8 as qty from stock_count_line l join item i on i.id = l.item_id where i.location_id = $1 and i.name in ($2, $3) order by i.name, l.created_at`,
        [siteId, `${P} Import Beans`, `${P} Import Oats`],
      );
    await check(G6, "The storage-area column creates a new area and uses an existing one", async () => {
      const summary = await as(adminId, (c) => importCatalog(c, siteId, parse(placed([12, 7]))));
      const areasNow = await sql<{ name: string; items: number }>(
        `select a.name, (select count(*)::int from item_storage s join item i on i.id = s.item_id where s.storage_area_id = a.id and i.name like $3) as items
         from storage_area a where a.location_id = $1 and a.name = any($2::text[]) order by a.name`,
        [siteId, [shelfName, `${P} Dry Store`], `${P} Import %`],
      );
      must(summary.areasAdded === 1 && areasNow.length === 2, `One new area should be made and the existing one reused, but the app reports ${summary.areasAdded ?? 0} added and ${areasNow.length} areas with those names.`);
      must(areasNow.find((a) => a.name === shelfName)?.items === 2 && areasNow.find((a) => a.name === `${P} Dry Store`)?.items === 1, "The items were not placed in their areas.");
      return `Three rows named a storage area: "${shelfName}" did not exist and was created with its 2 items; "${P} Dry Store" already existed and the third item was simply placed in it (no second area of that name).`;
    });
    await check(G6, "The on-hand column makes an opening count only for items never counted before", async () => {
      const first = await openingLines();
      must(first.length === 2 && first[0].qty === 12 && first[1].qty === 7, `The first import should have left opening counts of 12 and 7, but found ${first.map((l) => l.qty).join(", ") || "none"}.`);
      const summary = await as(adminId, (c) => importCatalog(c, siteId, parse(placed([99, 98]))));
      const again = await openingLines();
      must(!summary.openingCounts && again.length === 2 && again[0].qty === 12 && again[1].qty === 7, `A second import must not count the items again, but the app reports ${summary.openingCounts ?? 0} opening counts and the amounts are ${again.map((l) => l.qty).join(", ")}.`);
      return "The spreadsheet's on-hand amounts (12 and 7) became the two new items' opening counts. Importing again with 99 and 98 changed nothing: an item that has a count keeps its real count.";
    });

    // =====================================================================================
    // Recipes and food cost
    // =====================================================================================
    const G7 = "Recipes and food cost";
    let burger: string | undefined;
    const plate = async () => {
      const id = need(burger, "The burger recipe");
      return need((await as(manager, (c) => listRecipes(c, siteId))).find((r) => r.id === id), "The burger recipe").cost;
    };
    await check(G7, "A recipe with a sub-recipe (a sauce made in-house) gets a plate cost", async () => {
      const refused = await refusal(() => as(buyer, (c) => saveRecipe(c, siteId, { name: `${P} Not Allowed`, isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 5, active: true })));
      must(refused, "A buyer was able to create a recipe (only managers and admins should).");
      const sauce = need(await as(manager, (c) => saveRecipe(c, siteId, { name: `${P} House Sauce`, isSubRecipe: true, yieldQty: 32, yieldUnit: "oz", menuPrice: null, active: true })), "The sauce recipe");
      burger = need(await as(manager, (c) => saveRecipe(c, siteId, { name: `${P} Burger`, isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 8, active: true })), "The burger recipe");
      const b = burger;
      await as(manager, (c) => addRecipeLine(c, siteId, sauce, { source: `item:${it.recipeMayo}`, qty: 2, unit: "lb" }));
      await as(manager, (c) => addRecipeLine(c, siteId, b, { source: `item:${it.recipeBun}`, qty: 1, unit: "each" }));
      await as(manager, (c) => addRecipeLine(c, siteId, b, { source: `recipe:${sauce}`, qty: 1.5, unit: "" }));
      const cost = await plate();
      must(cost.complete && cost.cost === 0.65, `The burger should cost $0.65 (bun $0.50 + 1.5 oz of sauce at $0.10), but the app has ${cost.cost}${cost.complete ? "" : ` (missing: ${cost.missing.join("; ")})`}.`);
      return "A manager built a house sauce (2 lb of mayo makes 32 oz) and a burger using 1 bun and 1.5 oz of that sauce: the plate cost came to $0.65 (bun $0.50 + sauce $0.15). A buyer could not create a recipe.";
    });
    await check(G7, "The plate cost changes when an invoice posts a new price", async () => {
      need(burger, "The burger recipe");
      await posting("auto_post_clean");
      const id = await arrive(bill(names.echidna, "RECIPE-PRICE", [item("RB1", "Sesame bun", 2, "CS", 25.2)]));
      if ((await invoice(id)).status !== "posted") await as(manager, (c) => postInvoice(c, siteId, id));
      const cost = await plate();
      must((await price(p.recipeBun)) === 25.2, "The bun's price did not change when the invoice posted.");
      must(cost.cost === 0.675, `With buns at $25.20 a case the burger should cost $0.675, but the app has ${cost.cost}.`);
      return "An invoice raised the bun from $24.00 to $25.20 a case of 48; as soon as it posted, the burger's plate cost moved from $0.65 to $0.675.";
    });
    await check(G7, "An item nobody has reviewed does not feed the plate cost", async () => {
      const id = need(burger, "The burger recipe");
      const before = await plate();
      await as(manager, (c) => addRecipeLine(c, siteId, id, { source: `item:${it.recipeGarnish}`, qty: 1, unit: "each" }));
      const unreviewed = await plate();
      must(unreviewed.cost === before.cost && !unreviewed.complete && unreviewed.missing.some((m) => /not been checked/i.test(m)), `The unreviewed garnish should be left out and reported, but the cost went from ${before.cost} to ${unreviewed.cost}.`);
      const garnish = need(await as(buyer, (c) => getItem(c, siteId, it.recipeGarnish)), "The garnish item");
      await as(buyer, (c) => saveItem(c, siteId, { ...garnish, reviewed: true }));
      const reviewed = await plate();
      must(reviewed.complete && near(reviewed.cost, before.cost + 0.5, 0.0001), `Once reviewed the garnish ($0.50) should be added, but the cost is ${reviewed.cost}.`);
      return `A garnish that is still "not reviewed" was added to the burger: the plate cost stayed at $${before.cost} and the recipe says "${unreviewed.missing[0]}". After a buyer marked the item reviewed, its $0.50 was added ($${reviewed.cost}).`;
    });
    await check(G7, "A day's sales can be saved (and corrected) by a manager", async () => {
      const existing = await one<{ sales: number }>(`select net_sales::float8 as sales from sales_day where location_id = $1 and business_date = $2::date`, [siteId, today]);
      if (existing) salesBefore = { date: today, sales: existing.sales };
      const refused = await refusal(() => as(buyer, (c) => saveSalesDay(c, siteId, today, 900)));
      must(refused, "A buyer was able to enter sales (only managers and admins should).");
      await as(manager, (c) => saveSalesDay(c, siteId, today, 900));
      await as(manager, (c) => saveSalesDay(c, siteId, today, 1000));
      const rows = await sql<{ sales: number }>(`select net_sales::float8 as sales from sales_day where location_id = $1 and business_date = $2::date`, [siteId, today]);
      must(rows.length === 1 && rows[0].sales === 1000, `One sales day of $1,000.00 was expected, but found ${rows.length} (${rows[0]?.sales}).`);
      return `A manager entered today's net sales as $900.00 and then corrected them to $1,000.00: one sales day is stored, at $1,000.00. A buyer could not enter sales.${existing ? ` (Today already had ${usd(existing.sales)}; that figure is put back when the scenarios finish.)` : ""}`;
    });
    await check(G7, "Food cost % counts food and drink only: packaging and supplies are left out", async () => {
      const before = await as(manager, (c) => getFoodCost(c, siteId, 14));
      const bunPrice = need(await price(p.recipeBun), "The bun's price");
      const id = await arrive(bill(names.echidna, "FOOD-COST", [item("RB1", "Sesame bun", 2, "CS", bunPrice), item("RC1", "Paper cup", 1, "CS", 50), item("RS1", "Dish soap", 1, "CS", 20)]));
      if ((await invoice(id)).status !== "posted") await as(manager, (c) => postInvoice(c, siteId, id));
      const after = await as(manager, (c) => getFoodCost(c, siteId, 14));
      const food = round2(2 * bunPrice);
      const otherBefore = before.days.find((d) => d.date === today)?.other ?? 0;
      const otherAfter = after.days.find((d) => d.date === today)?.other ?? 0;
      must(near(after.foodCost - before.foodCost, food), `Only the ${usd(food)} of buns should be added to food cost, but it rose by ${usd(after.foodCost - before.foodCost)}.`);
      must(near(otherAfter - otherBefore, 70), `The $70.00 of cups and soap should be kept apart, but that figure rose by ${usd(otherAfter - otherBefore)}.`);
      must(after.sales > 0 && after.pct === Math.round((after.foodCost / after.sales) * 1000) / 10, "The food cost % is not food spend divided by sales.");
      return `An invoice with ${usd(food)} of buns, $50.00 of paper cups and $20.00 of dish soap was posted: food cost rose by exactly ${usd(food)}, the other $70.00 is shown separately, and food cost is ${after.pct}% of ${usd(after.sales)} sales.`;
    });

    // =====================================================================================
    // Alerts
    // =====================================================================================
    const G8 = "Alerts";
    let belowPar: string | undefined;
    await check(G8, "An item counted below its minimum raises a below-par alert", async () => {
      await count(counter, w.areas.alert, [{ itemId: it.tomatoes, qty: { each: 4 } }]);
      await dueAlerts();
      const raised = (await alerts("below_par", "item_id", it.tomatoes)).filter((a) => !a.resolved);
      must(raised.length === 1 && Number(raised[0].payload.on_hand) === 4 && Number(raised[0].payload.minimum) === 10, `One below-par alert (4 on hand, minimum 10) was expected, but found ${raised.length}.`);
      belowPar = raised[0].id;
      return "Tomatoes (minimum 10) were counted at 4: the alert check raised one \"Below par\" alert showing 4 on hand against a minimum of 10.";
    });
    await check(G8, "The below-par alert clears when stock is back", async () => {
      const id = need(belowPar, "The below-par alert");
      await receive(receiver, sup.alt, [{ supplierItemId: p.tomatoes.id, qtyReceived: 2 }]);
      await dueAlerts();
      const row = await one<{ resolved: boolean }>(`select (resolved_at is not null) as resolved from alert where id = $1`, [id]);
      const open = (await alerts("below_par", "item_id", it.tomatoes)).filter((a) => !a.resolved);
      must(row?.resolved && open.length === 0, "The below-par alert stayed open after the delivery.");
      return "2 packs of 10 tomatoes were received (24 on hand): the next alert check closed the \"Below par\" alert by itself.";
    });
    await check(G8, "An alert can be marked as dealt with", async () => {
      const receiptId = need(shortReceipt, "The short delivery");
      const [alert] = await alerts("shortage", "receipt_id", receiptId);
      must(alert && !alert.resolved, "The short-delivery alert is not open.");
      const byCounter = await as(counter, (c) => resolveAlert(c, siteId, alert.id));
      must(!byCounter, "A counter was able to close an alert.");
      const first = await as(buyer, (c) => resolveAlert(c, siteId, alert.id));
      const again = await as(buyer, (c) => resolveAlert(c, siteId, alert.id));
      const now = (await alerts("shortage", "receipt_id", receiptId))[0];
      must(first && !again && now.resolved, "The alert was not closed exactly once.");
      return "The buyer marked the \"Short delivery\" alert as dealt with and it closed; doing it again did nothing, and a counter could not close it.";
    });
    await check(G8, "Running the alert check twice does not raise anything twice", async () => {
      await dueAlerts();
      const before = (await sql<{ n: number }>(`select count(*)::int as n from alert where location_id = $1`, [siteId]))[0].n;
      await dueAlerts();
      await as(manager, (c) => raiseDueAlerts(c, siteId));
      const after = (await sql<{ n: number }>(`select count(*)::int as n from alert where location_id = $1`, [siteId]))[0].n;
      const late = lateOrder ? await alerts("order_not_received", "order_id", lateOrder) : [];
      must(after === before, `The second and third runs should add nothing, but the site went from ${before} to ${after} alerts.`);
      must(!lateOrder || late.length === 1, `The late order should still have exactly one alert, but it has ${late.length}.`);
      return `The alert check was run three times in a row: the site had ${before} alerts before and ${after} after, and the late order still has exactly one.`;
    });

    // =====================================================================================
    // Security
    // =====================================================================================
    const G9 = "Security";
    const sees = async (userId: string) => ({
      site: await as(userId, (c) => getSite(c, siteId)),
      suppliers: (await as(userId, (c) => listSuppliers(c, siteId))).length,
      items: (await as(userId, (c) => listItemsPage(c, siteId))).total,
      invoices: (await as(userId, (c) => listInvoices(c, siteId))).length,
      orders: (await as(userId, (c) => listOrders(c, siteId))).length,
      credits: (await as(userId, (c) => listCredits(c, siteId))).length,
    });
    await check(G9, "A signed-in person with no role sees no items, suppliers, invoices or orders", async () => {
      const seen = await sees(w.nobody);
      must(seen.site === null && seen.suppliers + seen.items + seen.invoices + seen.orders + seen.credits === 0, `Someone with no role should see nothing, but saw ${seen.suppliers} suppliers, ${seen.items} items, ${seen.invoices} invoices and ${seen.orders} orders.`);
      return "A signed-in account with no role opened the site: the site itself was not found, and the lists of items, suppliers, invoices, orders and credits were all empty.";
    });
    await check(G9, "A person from a second site cannot read the first site's data", async () => {
      const seen = await sees(w.outsider);
      const own = await as(w.outsider, (c) => getSite(c, w.otherSite));
      const order = lateOrder ? await as(w.outsider, (c) => getOrder(c, siteId, need(lateOrder, "The order"))) : null;
      must(own !== null, "The person could not open their own site.");
      must(seen.site === null && order === null && seen.suppliers + seen.items + seen.invoices + seen.orders + seen.credits === 0, `An admin of another site should see nothing here, but saw ${seen.suppliers} suppliers, ${seen.items} items, ${seen.invoices} invoices and ${seen.orders} orders.`);
      return "A person who is an admin of \"Scenario Second Site\" (and can open it) asked for this site's items, suppliers, invoices, orders, credits and one order by its id: everything came back empty.";
    });
    await check(G9, "A person from a second site cannot write to the first site", async () => {
      const name = `${P} Intruder`;
      const attempts = {
        "add an item": await refusal(() => as(w.outsider, (c) => saveItem(c, siteId, { name, costGroup: "food", units: [{ unit: "each", factor: 1 }], areaIds: [] }))),
        "add a supplier": await refusal(() => as(w.outsider, (c) => saveSupplier(c, siteId, { name, active: true }))),
        "place an order": await refusal(() => placeOrder(w.outsider, sup.ord, [{ supplierItemId: p.cups.id, qty: 1 }])),
        "receive a delivery": await refusal(() => receive(w.outsider, sup.ord, [{ supplierItemId: p.cups.id, qtyReceived: 1 }])),
        "save a count": await refusal(() => count(w.outsider, shelf, [{ itemId: it.bananas, qty: { each: 1 } }])),
        "add an invoice": await refusal(() => arrive(bill(names.numbat, "INTRUDER", [item("JUI-SDL1232", "Ketchup 1 gal", 1, "CS", 30)]), w.outsider)),
      };
      const through = Object.entries(attempts).filter(([, refused]) => !refused).map(([what]) => what);
      const changedPrice = (await as(w.outsider, (c) => c.query(`update supplier_item set last_price = 0.01 where id = $1 returning id`, [p.cups.id]))).rows.length;
      const left = await one(
        `select 1 from item where location_id = $1 and name = $2 union all select 1 from supplier where location_id = $1 and name = $2
         union all select 1 from invoice where location_id = $1 and invoice_number = $3`,
        [siteId, name, `SCN-${w.run}-INTRUDER`],
      );
      must(through.length === 0 && changedPrice === 0 && !left, `Every write should be refused, but this went through: ${through.join(", ") || "a direct price change or a saved record"}.`);
      return "The second site's admin tried to add an item, add a supplier, place an order, receive a delivery, save a count, add an invoice and change a price at this site: every attempt was refused and nothing was saved.";
    });
    await check(G9, "A counter cannot see invoices or credits (money)", async () => {
      const seen = await sees(counter);
      must(seen.site !== null && seen.items > 0, "The counter should still see the site and its items.");
      must(seen.invoices === 0 && seen.credits === 0, `A counter should see no invoices or credits, but saw ${seen.invoices} and ${seen.credits}.`);
      return `A counter opened the site: ${seen.items} items and ${seen.suppliers} suppliers are visible for counting, but the invoice and credit lists are empty for them.`;
    });
    await check(G9, "The change log records who changed an item", async () => {
      const item0 = need(await as(buyer, (c) => getItem(c, siteId, it.bananas)), "The item");
      await as(buyer, (c) => saveItem(c, siteId, { ...item0, par: 12 }));
      const changes = await as(manager, (c) => listChanges(c, siteId, "item"));
      const change = changes.find((c) => c.action === "update" && c.newRow?.id === it.bananas);
      must(change && change.changedBy === buyer && Number(change.newRow?.par) === 12 && change.oldRow?.par == null, "The change log does not show the buyer's change of par from empty to 12.");
      const forCounter = await as(counter, (c) => listChanges(c, siteId, "item"));
      must(forCounter.length === 0, "A counter can read the change log.");
      return `A buyer set the par of one item to 12: the manager's change log shows the item, the old and new values, the buyer's account and the time (${change.changedAt}). A counter cannot read the log.`;
    });
    await check(G9, "Only an admin can change the site's settings", async () => {
      const settings = need(await as(buyer, (c) => getSiteSettings(c, siteId)), "The site's settings");
      const byBuyer = await as(buyer, (c) => saveSiteSettings(c, siteId, { ...settings, orderApproval: settings.orderApproval === "none" ? "manager" : "none" }));
      const byManager = await as(manager, (c) => saveSiteSettings(c, siteId, { ...settings, orderApproval: settings.orderApproval === "none" ? "manager" : "none" }));
      const after = need(await as(buyer, (c) => getSiteSettings(c, siteId)), "The site's settings");
      must(!byBuyer && !byManager && after.orderApproval === settings.orderApproval, "Someone who is not an admin changed the order-approval setting.");
      return "A buyer and a manager each tried to flip the order-approval setting: both were refused and the setting did not change.";
    });
  } finally {
    await restore();
  }
  return results;
}
