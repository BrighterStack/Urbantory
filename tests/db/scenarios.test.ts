import { afterAll, beforeAll, expect, it } from "vitest";
import { saveArea, saveItem, saveSupplier, saveSupplierItem, submitCount } from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import { runScenarios, type ScenarioResult } from "../../trial/scenarios";
import { createPgTestDb, ids } from "./helpers";

// Runs the whole scenario checklist (trial/scenarios.ts) against the standard test database with
// a small made-up catalog. The same checklist is run at the end of the MarketMan rehearsal.
// Synthetic data only.

const admin = "00000000-0000-0000-0000-00000000a009";
const site = ids.siteA;
/** Extra made-up items, to see how long the checklist takes on a catalog the size of a real one: SCENARIO_BULK=1400. */
const BULK = Number(process.env.SCENARIO_BULK ?? 0);

let conn: Queryable;
let close: () => Promise<void>;
const as = <T>(userId: string, fn: (q: Queryable) => Promise<T>) => withUser(conn, userId, fn);

beforeAll(async () => {
  const pg = await createPgTestDb();
  conn = pg.conn;
  close = pg.close;
  await conn.query(
    `insert into user_role (location_id, user_id, role) select $1, $2, r::public.app_role from unnest(array['counter','receiver','buyer','manager','admin']) r`,
    [site, admin],
  );

  // A small catalog: 3 suppliers, 10 items in 2 areas, each with a price, all counted once.
  const areaIds: string[] = [];
  for (const [index, name] of ["Test Cooler", "Test Dry Shelf"].entries()) {
    await as(admin, (q) => saveArea(q, site, { name, sortOrder: index + 1, active: true }));
    areaIds.push(((await conn.query(`select id from storage_area where location_id = $1 and name = $2`, [site, name])).rows[0] as { id: string }).id);
  }
  const suppliers: string[] = [];
  for (const name of ["Test Harbor Produce", "Test Mill Dry Goods", "Test Dairy Depot"]) {
    suppliers.push((await as(admin, (q) => saveSupplier(q, site, { name, orderDays: [], active: true })))!);
  }
  const catalog: [name: string, supplier: number, area: number, perPack: number, price: number, par: number, onHand: number][] = [
    ["Test Tomatoes", 0, 0, 20, 18, 40, 12],
    ["Test Onions", 0, 0, 50, 22, 50, 60],
    ["Test Lemons", 0, 0, 115, 34.5, 100, 40],
    ["Test Cilantro", 0, 0, 30, 15, 30, 10],
    ["Test Rice", 1, 1, 50, 31, 100, 75],
    ["Test Flour", 1, 1, 50, 19.5, 100, 20],
    ["Test Napkins", 1, 1, 6000, 42, 6000, 9000],
    ["Test Cooking Oil", 1, 1, 6, 48, 12, 4],
    ["Test Butter", 2, 0, 36, 97.2, 36, 18],
    ["Test Cream", 2, 0, 12, 33.6, 24, 6],
  ];
  for (let n = 0; n < BULK; n++) catalog.push([`Test Bulk Item ${n + 1}`, n % 3, n % 2, 12, 10 + (n % 40), 24, n % 30]);
  const counted: { itemId: string; qty: Record<string, number> }[][] = [[], []];
  for (const [index, [name, supplier, area, unitsPerPack, price, par, onHand]] of catalog.entries()) {
    const itemId = (await as(admin, (q) =>
      saveItem(q, site, { name, costGroup: name === "Test Napkins" ? "packaging" : "food", units: [{ unit: "each", factor: 1 }], par, areaIds: [areaIds[area]], reviewed: true }),
    ))!;
    await as(admin, (q) => saveSupplierItem(q, site, { itemId, supplierId: suppliers[supplier], code: `T-${1000 + index}`, description: `${name} case`, unitsPerPack, pricedBy: "pack", price }));
    counted[area].push({ itemId, qty: { each: onHand } });
  }
  for (const [area, entries] of counted.entries()) {
    await as(admin, (q) => submitCount(q, site, { areaId: areaIds[area], userId: admin, clientId: crypto.randomUUID(), entries }));
  }
  // A real database keeps its statistics fresh by itself; this throwaway one does not, and without
  // them the all-suppliers order sheet takes minutes on a big catalog.
  await conn.query(`analyze`);
}, 600_000);

afterAll(async () => close?.());

// A scenario listed here is known to fail because of a bug in the app (not in the checklist).
// The checklist reports it as failed on purpose; take the name out once the app is fixed.
const KNOWN_APP_BUGS: string[] = [];

async function runAndCheck() {
  const started = Date.now();
  const results: ScenarioResult[] = await runScenarios({ q: conn, siteId: site, adminId: admin, asUser: as });
  const seconds = Math.round((Date.now() - started) / 100) / 10;

  const groups = new Map<string, number>();
  for (const r of results) groups.set(r.group, (groups.get(r.group) ?? 0) + 1);
  if (process.env.SCENARIO_PRINT) console.log(results.map((r) => `${r.ok ? "ok  " : "FAIL"} [${r.group}] ${r.name}\n       ${r.detail}`).join("\n"));
  console.log(`${results.length} scenarios in ${seconds}s: ${[...groups].map(([g, n]) => `${g} ${n}`).join(", ")}`);

  const failed = results.filter((r) => !r.ok);
  const unexpected = failed.filter((r) => !KNOWN_APP_BUGS.includes(r.name));
  const fixed = KNOWN_APP_BUGS.filter((name) => !failed.some((r) => r.name === name));
  expect(results.length).toBeGreaterThan(90);
  expect(unexpected, `\n${unexpected.map((r) => `[${r.group}] ${r.name}\n    ${r.detail}`).join("\n")}\n`).toEqual([]);
  expect(fixed, "These are listed as known app bugs but now pass: take them off the list").toEqual([]);

  // Everything it leaves behind is recognisable, and the site's settings are back as they were.
  const strays = (await conn.query(`select invoice_number from invoice where location_id = $1 and invoice_number is not null and upper(invoice_number) not like 'SCN%'`, [site])).rows;
  expect(strays).toEqual([]);
  const settings = (await conn.query(`select order_approval::text as a, invoice_posting::text as p, price_jump_pct from location where id = $1`, [site])).rows[0];
  expect(settings).toEqual({ a: "none", p: "approve_all", price_jump_pct: null });
}

it("every scenario of the core loop passes", runAndCheck, 600_000);

// The rehearsal may be run again on a database that was kept: the second run must not trip over the first.
it("the checklist can be run again on the same database", runAndCheck, 600_000);
