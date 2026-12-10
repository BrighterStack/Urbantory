import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "pg";
import { it } from "vitest";
import { countUnitName, type ImportRow } from "@/lib/catalog/import";
import {
  approveOrder,
  confirmSupplierOrder,
  createOrder,
  findCountGaps,
  getCountSheet,
  getOrder,
  importCatalog,
  listAreas,
  listItems,
  listItemsPage,
  listOrders,
  markOrderSent,
  submitCount,
  submitReceipt,
  type CountEntry,
} from "@/lib/data";
import { withUser, type Queryable } from "@/lib/db";
import { createInvoice, getInvoice, listAlerts, listCredits, listInvoices, postInvoice, raiseDueAlerts } from "@/lib/invoices/data";
import { readInvoice, readerConfigured, type InvoiceRead } from "@/lib/invoices/read";
import { getOrderSheetAll } from "@/lib/order-plan";
import { readableType } from "@/lib/upload";
import { invoicePdf, type PrintedInvoice } from "./pdf";
import { getFoodCost, saveSalesDay } from "@/lib/recipes/data";

// A dress rehearsal with real data, on this computer only.
//
//   MARKETMAN_DIR=<folder> npx vitest run --config vitest.trial.config.ts
//
// <folder> holds items.json, prices.json and orders.json read from MarketMan. It must be OUTSIDE
// this repository: real supplier names and prices never go into the code. The script builds a
// throwaway database in <folder>/db, loads the catalog through the app's own import, then replays
// one real week of orders in the order the kitchen works: count, order, receive, invoice, sales.
// It writes what happened, and what went wrong, to <folder>/report.md.
// `npm run dev:local -- <folder>/db` then opens the app on that database.

const DIR = process.env.MARKETMAN_DIR ?? "";
const USER = "119f75ed-bef6-4e84-9a70-a0bfc621081d"; // the local test admin (same id dev-local signs in as)
const WEEK = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"];

type Table = { fields: string[]; rows: unknown[][] };
type MmOrder = { id: string; sent: string; delivery: string; supplier: string; total: string; lines: [number, string, string, number, string, number, number][] };

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const iso = (mdy: string) => `${mdy.slice(6, 10)}-${mdy.slice(0, 2)}-${mdy.slice(3, 5)}`;
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// MarketMan category -> our cost group and the storage area to count it in. A first guess for
// the rehearsal; the real mapping is Izzy's to confirm.
// Which suppliers only sell supplies or packaging is real-world knowledge about Bun's suppliers, so it
// is read from <folder>/mapping.json and not written here.
let SUPPLY_VENDORS = /^$/;
let PACKAGING_VENDORS = /^$/;
function costGroup(category: string, supplier: string): ImportRow["costGroup"] {
  if (/drink/i.test(category)) return "beverage";
  if (/paper/i.test(category)) return "packaging";
  if (/suppl|monthly|print/i.test(category)) return "supplies";
  if (category) return "food";
  if (PACKAGING_VENDORS.test(supplier)) return "packaging";
  if (SUPPLY_VENDORS.test(supplier)) return "supplies";
  return "food";
}
const AREA_FOR: [RegExp, string][] = [
  [/produce/i, "Produce"],
  [/meat/i, "Meat General"],
  [/drink/i, "Drinks"],
  [/bread/i, "Bread & Other"],
  [/frozen/i, "Freezer"],
  [/dry|food/i, "Dry Goods"],
  [/monthly|print/i, "Monthly"],
  [/paper|suppl/i, "Storage Room"],
];
// MarketMan's unit names go through the import's own list of short names ("EA" -> each, "gal" -> gallon).
const unitName = (u: unknown) => countUnitName(clean(u) || "ea");
const AREAS = ["Bread & Other", "Condiment Station Cabinet", "Drinks", "Dry Goods", "Freezer", "Fridge", "Front Station", "Kitchen Stations", "Meat Backup", "Meat General", "Monthly", "Produce", "Storage Room", "Trailer"];

it.skipIf(!DIR)("replays a real week from MarketMan", async () => {
  const inRepo = path.resolve(DIR).toLowerCase().startsWith(process.cwd().toLowerCase());
  if (inRepo) throw new Error("MARKETMAN_DIR must be outside the repository: real supplier data does not go in the code.");
  const load = <T,>(name: string) => JSON.parse(readFileSync(path.join(DIR, name), "utf8")) as T;
  const mmItems = load<Table>("items.json");
  const mmPrices = load<Table>("prices.json");
  if (existsSync(path.join(DIR, "mapping.json"))) {
    const m = load<{ suppliesVendors?: string; packagingVendors?: string }>("mapping.json");
    if (m.suppliesVendors) SUPPLY_VENDORS = new RegExp(m.suppliesVendors, "i");
    if (m.packagingVendors) PACKAGING_VENDORS = new RegExp(m.packagingVendors, "i");
  }
  const mmOrders = load<{ orders: MmOrder[] }>("orders.json").orders;
  const col = (t: Table, row: unknown[], f: string) => row[t.fields.indexOf(f)];

  const notes: string[] = [];
  const problems: string[] = [];
  const say = (s: string) => notes.push(s);
  const problem = (s: string) => {
    if (!problems.includes(s)) problems.push(s);
  };
  const tryTo = async <T,>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      problem(`${what}: ${(err as Error).message.split("\n")[0].slice(0, 220)}`);
      return null;
    }
  };

  // ---- a fresh throwaway database ------------------------------------------------------
  const dbDir = path.join(DIR, "db");
  if (existsSync(dbDir)) rmSync(dbDir, { recursive: true, force: true });
  const db = new PGlite(dbDir);
  await db.exec(readFileSync(path.join(process.cwd(), "db", "postgres-compat.sql"), "utf8"));
  const migrations = path.join(process.cwd(), "supabase", "migrations");
  for (const f of readdirSync(migrations).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(path.join(migrations, f), "utf8"));
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1" });
  await server.start();
  const [host, port] = server.getServerConn().split(":");
  const conn = new Client({ host, port: Number(port), user: "postgres", password: "postgres", database: "postgres", ssl: false });
  await conn.connect();
  const q = conn as unknown as Queryable & { query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sql = async (text: string, params?: unknown[]) => (await conn.query(text, params)).rows as Record<string, any>[];
  const as = <T,>(fn: (q: Queryable) => Promise<T>) => withUser(q, USER, fn);

  const site = (await q.query(`select id, name from location where not is_demo order by created_at limit 1`)).rows[0] as { id: string; name: string };
  await q.query(
    `insert into user_role (location_id, user_id, role) select $1, $2, r::public.app_role from unnest(array['counter','receiver','buyer','manager','admin']) r on conflict do nothing`,
    [site.id, USER],
  );
  await q.query(`update location set order_approval = 'none' where id = $1`, [site.id]);

  // Everything done in one pretend day happens "now", then is moved back to the day it stands for.
  const backdate = async (since: string, days: number) => {
    if (days <= 0) return;
    await q.query(`set session_replication_role = replica`); // rules that freeze posted records would refuse the move
    try {
      await q.query(`update stock_count set count_date = count_date - $2::int where created_at >= $1`, [since, days]);
      await q.query(`update price_history set effective_date = effective_date - $2::int where created_at >= $1 and effective_date >= current_date`, [since, days]).catch(() => {});
      const cols = (await q.query(`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and data_type = 'timestamp with time zone'`)).rows as { t: string; c: string }[];
      for (const { t, c } of cols) await q.query(`update public."${t}" set "${c}" = "${c}" - make_interval(days => $2::int) where "${c}" >= $1`, [since, days]);
    } finally {
      await q.query(`set session_replication_role = origin`);
    }
  };
  const clock = async () => String((await sql(`select clock_timestamp()::text as t`))[0].t);

  // ---- 1. catalog, through the app's own import -------------------------------------------
  const itemById = new Map(mmItems.rows.map((r) => [col(mmItems, r, "ItemID") as number, r]));
  const packFromOrders = new Map<string, string>();
  for (const o of mmOrders) for (const l of o.lines) packFromOrders.set(`${norm(o.supplier)}|${norm(l[1])}`, clean(l[4]).replace(/^\(|\)$/g, ""));

  // Only what Bun actually counts gets a storage area and an opening amount. MarketMan was not read
  // for which shelf each item sits on, so the area is a first guess from the category.
  const shelf = (item: unknown[]) => {
    if (!col(mmItems, item, "LastCountDate")) return {};
    const category = clean(col(mmItems, item, "Category"));
    return { area: AREA_FOR.find(([re]) => re.test(category))?.[1] ?? "Storage Room", onHand: Math.max(0, Number(col(mmItems, item, "StockCount")) || 0) };
  };
  const rows: ImportRow[] = [];
  const seenItems = new Set<number>();
  let oddPacks = 0;
  let noPrice = 0;
  for (const p of mmPrices.rows) {
    const item = itemById.get(col(mmPrices, p, "ItemID") as number);
    if (!item) continue;
    seenItems.add(col(mmPrices, p, "ItemID") as number);
    const supplier = clean(col(mmPrices, p, "VendorName"));
    const description = clean(col(mmPrices, p, "CatalogItemName"));
    const price = Number(col(mmPrices, p, "Price")) || 0;
    const each = Number(col(mmPrices, p, "PriceViewPerItem")) || 0;
    let unitsPerPack = price > 0 && each > 0 ? Math.round((price / each) * 1000) / 1000 : Number(col(mmItems, item, "Ratio")) || 1;
    if (!(unitsPerPack > 0)) unitsPerPack = 1;
    if (Math.abs(unitsPerPack - Math.round(unitsPerPack)) > 0.01 && String(col(mmItems, item, "ItemMeasureTypeName")) === "EA") oddPacks += 1;
    if (!(price > 0)) noPrice += 1;
    const category = clean(col(mmItems, item, "Category"));
    rows.push({
      line: rows.length + 2,
      item: clean(col(mmItems, item, "Name")).slice(0, 120),
      costGroup: costGroup(category, supplier),
      category: category || null,
      unit: unitName(col(mmItems, item, "ItemMeasureTypeName")),
      par: (col(mmItems, item, "Par") as number | null) || null,
      min: (col(mmItems, item, "Min") as number | null) || null,
      supplier,
      code: clean(col(mmPrices, p, "BarcodeVendor")) || null,
      description: description.slice(0, 200),
      pack: packFromOrders.get(`${norm(supplier)}|${norm(description)}`) ?? (clean(col(mmItems, item, "OnHandCountDefName")) || null),
      unitsPerPack,
      pricedBy: "pack",
      price: price > 0 ? price : null,
      ...shelf(item),
    });
  }
  for (const item of mmItems.rows) {
    if (seenItems.has(col(mmItems, item, "ItemID") as number)) continue;
    const category = clean(col(mmItems, item, "Category"));
    rows.push({ line: rows.length + 2, item: clean(col(mmItems, item, "Name")).slice(0, 120), costGroup: costGroup(category, ""), category: category || null, unit: unitName(col(mmItems, item, "ItemMeasureTypeName")), par: null, min: null, supplier: null, code: null, description: null, pack: null, unitsPerPack: null, pricedBy: "pack", price: null, ...shelf(item) });
  }

  // The whole catalog goes through the app's own import, in one go, as an admin would do it:
  // storage areas, opening amounts, new count units and reused supplier codes included.
  for (const [i, name] of AREAS.entries()) await q.query(`insert into storage_area (location_id, name, sort_order) values ($1, $2, $3) on conflict do nothing`, [site.id, name, i + 1]);
  let mark = await clock();
  const t0 = Date.now();
  const summary = await tryTo("Importing the whole catalog in one go", () => as((x) => importCatalog(x, site.id, rows)));
  if (!summary) throw new Error("The catalog import was refused: " + problems.join(" | "));
  await q.query(`analyze`); // a real database keeps its statistics fresh by itself; this throwaway one does not
  await backdate(mark, 10);
  say(`**Catalog import** (${Math.round((Date.now() - t0) / 1000)}s, one file, no hand fixes): ${rows.length} rows from MarketMan → ${summary.itemsAdded} items, ${summary.suppliersAdded} suppliers, ${summary.productsAdded} supplier products.`);
  say(`**Storage and opening stock, by the import**: ${AREAS.length} areas; ${summary.openingCounts ?? 0} items given an opening count (dated Nov 30) from MarketMan's on-hand figures.`);
  if (summary.unitsAdded?.length) say(`Count units the import added to the location by itself: ${summary.unitsAdded.join(", ")}.`);
  if (summary.notes?.length) {
    say(`**To check by a person** — ${summary.notes.length} supplier products share a product code with a different item in MarketMan. They were imported without the code and listed, instead of the whole file being refused.`);
    writeFileSync(path.join(DIR, "import-notes.txt"), summary.notes.join("\n"));
  }
  if (oddPacks) problem(`${oddPacks} products counted in "each" have a pack size that is not a whole number (the "8.33 × 12" kind of error in MarketMan). They were imported as they are and need fixing by a person.`);
  if (noPrice) say(`${noPrice} supplier products have no price in MarketMan.`);
  const blankCategory = rows.filter((r) => !r.category).length;
  if (blankCategory) problem(`${blankCategory} rows have no category in MarketMan, so their cost group (food / packaging / supplies) was guessed from the supplier. Izzy should confirm these.`);

  const areas = await as((x) => listAreas(x, site.id));
  const items = await as((x) => listItems(x, site.id));
  const itemIdByName = new Map(items.map((i) => [norm(i.name), i.id]));
  const areaOfItem = new Map<string, string>();
  for (const r of mmItems.rows) {
    const id = itemIdByName.get(norm(clean(col(mmItems, r, "Name")).slice(0, 120)));
    const a = shelf(r).area;
    if (id && a && !areaOfItem.has(id)) areaOfItem.set(id, a);
  }

  // What is on the shelf, kept by this script so each day's count is believable.
  const stock = new Map<string, number>();
  const parOf = new Map<string, number>();
  for (const r of mmItems.rows) {
    const id = itemIdByName.get(norm(clean(col(mmItems, r, "Name")).slice(0, 120)));
    if (!id || !areaOfItem.has(id)) continue;
    stock.set(id, Math.max(0, Number(col(mmItems, r, "StockCount")) || 0));
    parOf.set(id, Number(col(mmItems, r, "Par")) || 0);
  }

  const countAll = async (label: string) => {
    let lines = 0;
    let gaps = 0;
    for (const a of areas) {
      const sheet = await as((x) => getCountSheet(x, site.id, a.id));
      if (sheet.length === 0) continue;
      const entries: CountEntry[] = sheet.map((s) => ({ itemId: s.id, qty: { [s.units[0].unit]: Math.round((stock.get(s.id) ?? 0) * 100) / 100 } }));
      const found = await tryTo(`${label}: checking the count of ${a.name}`, () => as((x) => findCountGaps(x, site.id, a.id, entries)));
      gaps += found?.length ?? 0;
      const saved = await tryTo(`${label}: saving the count of ${a.name}`, () =>
        as((x) => submitCount(x, site.id, { areaId: a.id, userId: USER, clientId: randomUUID(), entries, recounted: (found ?? []).map((g) => g.itemId) })),
      );
      lines += saved?.lines ?? 0;
    }
    return { lines, gaps };
  };

  // ---- 3. the week ---------------------------------------------------------------------
  const product = new Map<string, { id: string; itemId: string; unitsPerPack: number }>();
  for (const r of (await q.query(`select si.id, si.item_id, si.description, si.units_per_pack::float8 as u, s.name from supplier_item si join supplier s on s.id = si.supplier_id where si.location_id = $1`, [site.id])).rows as Record<string, unknown>[]) {
    product.set(`${norm(r.name)}|${norm(r.description)}`, { id: String(r.id), itemId: String(r.item_id), unitsPerPack: Number(r.u) });
  }
  const supplierId = new Map((await sql(`select id, name from supplier where location_id = $1`, [site.id])).map((r) => [norm(r.name), String(r.id)]));

  // ---- the invoices: printed as PDFs, then read by the app's own reader --------------------
  // Each real order becomes the invoice its supplier would send (their name, the codes and prices
  // from MarketMan), laid out four different ways. Some get a fuel charge, tax, a deposit, freight
  // or a discount in the footer, and one has a price rise. The PDF is what the reader sees.
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const printed = new Map<string, { inv: PrintedInvoice; pdf: Buffer; /** One layout in four has no code column, like produce and meat suppliers. */ codes: boolean }>();
  for (const [n, mm] of mmOrders.entries()) {
    const lines = mm.lines.map((l, i) => {
      const unitPrice = n === 9 && i === 0 ? round2(l[5] * 1.14) : l[5];
      return { code: clean(l[2]) || null, description: clean(l[1]), pack: clean(l[4]).replace(/^\(|\)$/g, "") || null, qty: l[3], unit: "CS", unitPrice, total: round2(unitPrice * l[3]) };
    });
    const sub = round2(lines.reduce((t, l) => t + l.total, 0));
    const extras: PrintedInvoice["extras"] = [];
    if (n % 5 === 3) extras.push({ label: "Fuel surcharge", type: "fee", amount: 4.5 });
    if (n % 7 === 2) extras.push({ label: "Sales tax 6.625%", type: "tax", amount: round2(sub * 0.06625) });
    if (n % 9 === 4) extras.push({ label: "Bottle deposit", type: "deposit", amount: 2.4 });
    if (n % 13 === 6) extras.push({ label: "Freight", type: "freight", amount: 15 });
    if (n % 17 === 8) extras.push({ label: "Prompt order discount", type: "discount", amount: -5 });
    const inv: PrintedInvoice = {
      supplier: mm.supplier,
      address: `${100 + n} Rehearsal Road, Lakewood, NJ 08701`,
      phone: `732-555-01${String(n % 100).padStart(2, "0")}`,
      billTo: site.name,
      number: `MM-${mm.id}`,
      date: iso(mm.delivery),
      lines,
      extras,
      total: round2(sub + extras.reduce((t, e) => t + e.amount, 0)),
    };
    const style = [...norm(mm.supplier)].reduce((t, c) => t + c.charCodeAt(0), 0);
    printed.set(mm.id, { inv, pdf: invoicePdf(inv, style), codes: style % 4 !== 3 });
  }
  const pdfDir = path.join(DIR, "invoices-printed");
  const cacheDir = path.join(DIR, "ocr-cache");
  mkdirSync(pdfDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  for (const [id, p] of printed) writeFileSync(path.join(pdfDir, `${id}.pdf`), p.pdf);

  // What was read is kept beside the file, so running the rehearsal again does not pay to read it twice.
  const readFile = async (bytes: Buffer, type: "application/pdf" | "image/jpeg" | "image/png" | "image/webp"): Promise<InvoiceRead | null> => {
    const cache = path.join(cacheDir, `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.json`);
    if (existsSync(cache)) return JSON.parse(readFileSync(cache, "utf8")) as InvoiceRead;
    for (let attempt = 0; attempt < 3; attempt++) {
      const read = await readInvoice(bytes, type);
      if (read) {
        writeFileSync(cache, JSON.stringify(read));
        return read;
      }
      await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
    }
    return null;
  };
  const reads = new Map<string, InvoiceRead>();
  const ocr = { on: readerConfigured(), tried: 0, read: 0, fields: 0, fieldsRight: 0, lines: 0, linesRight: 0, perfect: 0, wrong: [] as string[] };
  if (ocr.on) {
    const queue = [...printed];
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          const [id, p] = job;
          ocr.tried += 1;
          const read = await readFile(p.pdf, "application/pdf");
          if (!read) {
            ocr.wrong.push(`${p.inv.supplier} ${p.inv.number}: could not be read at all.`);
            continue;
          }
          ocr.read += 1;
          reads.set(id, read);
          // Mark it against what was printed, field by field.
          const before = ocr.fields - ocr.fieldsRight;
          const check = (what: string, ok: boolean, got: unknown, want: unknown) => {
            ocr.fields += 1;
            if (ok) ocr.fieldsRight += 1;
            else if (ocr.wrong.length < 25) ocr.wrong.push(`${p.inv.supplier} ${p.inv.number}: ${what} read as "${String(got)}", printed "${String(want)}".`);
          };
          // A long description is cut short on the page; what is there must match.
          const sameText = (got: string | null, want: string) => norm(got) === norm(want) || (norm(got).length >= 30 && norm(want).startsWith(norm(got)));
          const near = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 0.005;
          check("supplier name", norm(read.supplier_name) === norm(p.inv.supplier), read.supplier_name, p.inv.supplier);
          check("invoice number", norm(read.invoice_number) === norm(p.inv.number), read.invoice_number, p.inv.number);
          check("invoice date", read.invoice_date === p.inv.date, read.invoice_date, p.inv.date);
          check("total", near(read.total, p.inv.total), read.total, p.inv.total);
          const got = read.lines.filter((l) => l.type === "item");
          check("number of product lines", got.length === p.inv.lines.length, got.length, p.inv.lines.length);
          for (const [i, want] of p.inv.lines.entries()) {
            const l = got[i];
            ocr.lines += 1;
            const right = Boolean(l) && near(l.qty, want.qty) && near(l.unit_price, want.unitPrice) && near(l.line_total, want.total) && (p.codes && want.code ? norm(l.code) === norm(want.code) : true) && sameText(l.description, want.description);
            if (right) ocr.linesRight += 1;
            else if (ocr.wrong.length < 25) ocr.wrong.push(`${p.inv.supplier} ${p.inv.number}, line ${i + 1}: read ${JSON.stringify(l ?? null)}, printed ${JSON.stringify(want)}.`);
            ocr.fields += 1;
            if (right) ocr.fieldsRight += 1;
          }
          for (const e of p.inv.extras) {
            const found = read.lines.find((l) => l.type === e.type && near(l.line_total, e.amount));
            check(`${e.label} as its own "${e.type}" line`, Boolean(found), read.lines.filter((l) => l.type !== "item").map((l) => `${l.type} ${l.line_total}`).join(", ") || "nothing", `${e.type} ${e.amount}`);
          }
          if (ocr.fields - ocr.fieldsRight === before) ocr.perfect += 1;
        }
      }),
    );
  } else {
    problem("The invoice reader has no key on this computer, so invoices were not read from their PDFs: the lines were handed over directly. Run the rehearsal through Railway to test reading.");
  }

  const placedOrders = new Map<string, { orderId: string; mm: MmOrder }>();
  const totals = { orders: 0, orderLines: 0, unmatched: 0, received: 0, shorts: 0, refused: 0, invoices: 0, posted: 0, held: 0, duplicates: 0 };
  const held: string[] = [];
  const failedOrders = new Set<string>();
  const reasons: Record<string, number> = {};
  let orderNo = 0;

  for (const [d, day] of WEEK.entries()) {
    const daysBack = 10 - (d + 1); // today is Dec 10
    mark = await clock();
    const label = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
    const line: string[] = [];

    // (a) Count. A day of service uses some of everything that has a par.
    for (const [id, onHand] of stock) stock.set(id, Math.max(0, onHand - (parOf.get(id) ?? 0) * 0.18));
    const counted = await countAll(label);
    line.push(`counted ${counted.lines} items${counted.gaps ? ` (${counted.gaps} asked for a recount)` : ""}`);

    // (b) Order. What Bun really sent that day (anything sent before the week goes out on day one).
    const toSend = mmOrders.filter((o) => !placedOrders.has(o.id) && !failedOrders.has(o.id) && (iso(o.sent) <= day || iso(o.delivery) === day));
    let sent = 0;
    for (const mm of toSend) {
      const sid = supplierId.get(norm(mm.supplier));
      const lines: { supplierItemId: string; qty: number }[] = [];
      for (const l of mm.lines) {
        const p = product.get(`${norm(mm.supplier)}|${norm(l[1])}`);
        if (p) lines.push({ supplierItemId: p.id, qty: l[3] });
        else totals.unmatched += 1;
      }
      if (!sid || lines.length === 0) {
        failedOrders.add(mm.id);
        problem(`${label}: an order to ${mm.supplier} could not be placed (supplier or products not found after import).`);
        continue;
      }
      const order = await tryTo(`${label}: placing an order with ${mm.supplier}`, () => as((x) => createOrder(x, site.id, { supplierId: sid, lines, expectedDate: iso(mm.delivery) })));
      if (!order) {
        failedOrders.add(mm.id);
        continue;
      }
      if (order.status === "pending_approval") await as((x) => approveOrder(x, site.id, order.id));
      await tryTo(`${label}: marking the order to ${mm.supplier} as sent`, () => as((x) => markOrderSent(x, site.id, order.id, "email")));
      orderNo += 1;
      if (orderNo % 3 !== 0) {
        // Two suppliers in three press Confirm on their link.
        const detail = await as((x) => getOrder(x, site.id, order.id));
        if (detail) await tryTo("Supplier confirming an order", () => confirmSupplierOrder(q, detail.trackingToken));
      }
      placedOrders.set(mm.id, { orderId: order.id, mm });
      totals.orders += 1;
      totals.orderLines += lines.length;
      sent += 1;
    }
    line.push(`sent ${sent} orders`);

    // (c) Receive what is due today, then (d) the invoice for each delivery.
    const due = [...placedOrders.values()].filter((o) => iso(o.mm.delivery) === day);
    let got = 0;
    let dayInvoices = 0;
    for (const [n, { orderId, mm }] of due.entries()) {
      const detail = await as((x) => getOrder(x, site.id, orderId));
      if (!detail) continue;
      const short = (totals.received + n) % 6 === 2; // one delivery in six arrives a case short
      const refuse = (totals.received + n) % 11 === 7; // now and then a line is refused at the door
      const receiptId = await tryTo(`${label}: receiving ${mm.supplier}`, () =>
        as((x) =>
          submitReceipt(x, site.id, {
            supplierId: detail.supplierId,
            orderId,
            userId: USER,
            receiverName: "Trial Receiver",
            clientId: randomUUID(),
            lines: detail.lines.map((l, i) => ({
              supplierItemId: l.supplierItemId,
              orderLineId: l.id,
              qtyReceived: i === 0 && short ? Math.max(0, l.qty - 1) : l.qty,
              problem: i === 0 && short ? ("short" as const) : i === 1 && refuse ? ("refused" as const) : null,
              note: i === 0 && short ? "One case short" : i === 1 && refuse ? "Refused: damaged" : null,
            })),
          }),
        ),
      );
      if (!receiptId) continue;
      got += 1;
      if (short) totals.shorts += 1;
      if (refuse && detail.lines.length > 1) totals.refused += 1;
      for (const [i, l] of detail.lines.entries()) {
        const p = [...product.values()].find((x) => x.id === l.supplierItemId);
        const qty = i === 0 && short ? Math.max(0, l.qty - 1) : i === 1 && refuse ? 0 : l.qty;
        if (p && stock.has(p.itemId)) stock.set(p.itemId, (stock.get(p.itemId) ?? 0) + qty * p.unitsPerPack);
      }

      // The supplier's invoice: the PDF as the reader read it (or, with no reader, the printed lines themselves).
      const paper = printed.get(mm.id)!;
      const total = paper.inv.total;
      const read: InvoiceRead = reads.get(mm.id) ?? {
        is_invoice: true,
        supplier_name: mm.supplier,
        supplier_address: null,
        supplier_phone: null,
        invoice_number: paper.inv.number,
        invoice_date: day,
        subtotal: null,
        tax: null,
        total,
        lines: [
          ...paper.inv.lines.map((l) => ({ type: "item" as const, code: l.code, description: l.description, pack: l.pack, qty: l.qty, unit: l.unit, unit_price: l.unitPrice, line_total: l.total })),
          ...paper.inv.extras.map((e) => ({ type: e.type, code: null, description: e.label, pack: null, qty: null, unit: null, unit_price: null, line_total: e.amount })),
        ],
      };
      const invoiceId = await tryTo(`${label}: taking in the invoice from ${mm.supplier}`, () => as((x) => createInvoice(x, site.id, { read, file: { name: `${paper.inv.number}.pdf`, contentType: "application/pdf", bytes: paper.pdf } })));
      if (!invoiceId) continue;
      totals.invoices += 1;
      dayInvoices += 1;
      const inv = await as((x) => getInvoice(x, site.id, invoiceId));
      if (inv?.status === "ready") {
        const ok = await tryTo(`${label}: posting the invoice from ${mm.supplier}`, async () => {
          await as((x) => postInvoice(x, site.id, invoiceId));
          return true;
        });
        if (ok) totals.posted += 1;
      } else if (inv) {
        totals.held += 1;
        const why = inv.holdReason ?? inv.lines.find((x) => x.needsReview)?.reviewReason ?? inv.status;
        held.push(`${mm.supplier} ${money(total)} — ${why}`);
        for (const x of inv.lines) if (x.needsReview) reasons[String(x.reviewReason).replace(/\d+(\.\d+)?/g, "N").slice(0, 110)] = (reasons[String(x.reviewReason).replace(/\d+(\.\d+)?/g, "N").slice(0, 110)] ?? 0) + 1;
      }
      // Once in the week the same invoice is emailed twice.
      if (totals.invoices === 14) {
        const again = await tryTo("Taking in the same invoice a second time", () => as((x) => createInvoice(x, site.id, { read })));
        const dup = again ? await as((x) => getInvoice(x, site.id, again)) : null;
        if (dup?.status === "duplicate") totals.duplicates += 1;
        else problem(`The same invoice sent twice was not caught as a duplicate (it came in as "${dup?.status}").`);
      }
    }
    totals.received += got;
    line.push(`received ${got} deliveries`, `${dayInvoices} invoices in`);

    // (e) The day's sales. Made up: Toast is not connected.
    const sales = [18500, 19200, 20100, 24800, 9800, 21500, 19900][d];
    await tryTo(`${label}: entering sales`, () => as((x) => saveSalesDay(x, site.id, day, sales)));
    await backdate(mark, daysBack);
    // The overnight round, as it would have run that night (only today's can be seen at the right date).
    await tryTo(`${label}: overnight alert check`, () => as((x) => raiseDueAlerts(x, site.id)));
    say(`- **${label}**: ${line.join(", ")}.`);
  }

  // ---- suppliers' own files, if any were put in <folder>/invoices ---------------------------
  const realDir = path.join(DIR, "invoices");
  const real: string[] = [];
  if (existsSync(realDir) && ocr.on) {
    for (const name of readdirSync(realDir).filter((f) => /\.(pdf|jpe?g|png|webp)$/i.test(f)).sort()) {
      const bytes = readFileSync(path.join(realDir, name));
      const ext = name.toLowerCase().split(".").pop() ?? "";
      const type = readableType(ext === "pdf" ? "application/pdf" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg", bytes);
      if (!type) {
        real.push(`${name}: not a PDF or photo the reader accepts.`);
        continue;
      }
      const read = await readFile(bytes, type);
      if (!read) {
        real.push(`${name}: could not be read.`);
        continue;
      }
      const id = await tryTo(`Taking in ${name}`, () => as((x) => createInvoice(x, site.id, { read, file: { name, contentType: type, bytes } })));
      const inv = id ? await as((x) => getInvoice(x, site.id, id)) : null;
      const items = read.lines.filter((l) => l.type === "item").length;
      const open = inv?.lines.filter((l) => l.needsReview).length ?? 0;
      real.push(`${name}: ${read.supplier_name ?? "supplier not read"}, ${items} product lines, total ${read.total ?? "?"} → ${inv?.status ?? "not saved"}${inv?.holdReason ? ` (${inv.holdReason})` : ""}${open ? `, ${open} lines for a person` : ""}.`);
    }
  }

  // ---- every scenario, on this same real catalog --------------------------------------------
  type Scenario = { group: string; name: string; ok: boolean; detail: string };
  let scenarios: Scenario[] = [];
  const scenarioStart = Date.now();
  try {
    const file = "./scenarios"; // by name, so the rehearsal still runs if the checks are not there
    const mod = (await import(/* @vite-ignore */ file)) as { runScenarios: (ctx: { q: Queryable; siteId: string; adminId: string; asUser: <T>(userId: string, fn: (x: Queryable) => Promise<T>) => Promise<T> }) => Promise<Scenario[]> };
    scenarios = await mod.runScenarios({ q, siteId: site.id, adminId: USER, asUser: (userId, fn) => withUser(q, userId, fn) });
  } catch (err) {
    problem(`The scenario checks could not run: ${(err as Error).message.split("\n")[0].slice(0, 200)}`);
  }
  const scenarioSeconds = Math.round((Date.now() - scenarioStart) / 1000);

  // ---- how long the busy screens take on this catalog, as a signed-in person -----------------
  const timings: string[] = [];
  const time = async (label: string, fn: () => Promise<unknown>) => {
    const t = Date.now();
    await tryTo(`Timing ${label}`, fn);
    timings.push(`- ${label}: ${((Date.now() - t) / 1000).toFixed(1)}s`);
  };
  await q.query(`analyze`);
  await time("Home page alert check", () => as((x) => raiseDueAlerts(x, site.id)));
  await time("Items list (first page of 100)", () => as((x) => listItemsPage(x, site.id, {})));
  await time("Items search", () => as((x) => listItemsPage(x, site.id, { search: "chicken" })));
  await time("New order sheet, every supplier", () => as((x) => getOrderSheetAll(x, site.id)));
  await time("Invoice list", () => as((x) => listInvoices(x, site.id, { view: "all" })));

  // ---- 4. where it all stands -----------------------------------------------------------
  const open = (await as((x) => listOrders(x, site.id, true))).length;
  const credits = await as((x) => listCredits(x, site.id));
  const alerts = (await as((x) => listAlerts(x, site.id))).filter((a) => !a.resolved);
  const byType: Record<string, number> = {};
  for (const a of alerts) byType[a.type] = (byType[a.type] ?? 0) + 1;
  const food = await tryTo("Working out food cost", () => as((x) => getFoodCost(x, site.id, 10)));
  const below = (await as((x) => listItems(x, site.id))).filter((i) => i.active && i.counted && i.par != null && i.onHand + i.onOrder < i.par).length;
  if (totals.unmatched) problem(`${totals.unmatched} order lines from MarketMan could not be matched to an imported product.`);

  const report = [
    `# MarketMan trial week — ${site.name}`,
    "",
    "Real catalog, prices and last week's orders (Dec 1–7) from MarketMan, replayed through Urbantory on a throwaway local database. Each order was printed as the supplier's invoice and read back by the app's invoice reader. Shorts, refusals, a price rise, footer charges, a duplicate invoice and daily sales were made up to exercise the rules.",
    "",
    "## What happened",
    "",
    ...notes,
    "",
    "## Totals",
    "",
    `- Orders sent: ${totals.orders} (${totals.orderLines} lines). Still open at the end: ${open}.`,
    `- Deliveries received: ${totals.received} (${totals.shorts} arrived short, ${totals.refused} had a line refused).`,
    `- Invoices taken in: ${totals.invoices}. Posted without anyone touching them: ${totals.posted}. Held for a person: ${totals.held}. Caught as a duplicate: ${totals.duplicates}.`,
    `- Credits raised: ${credits.length}, worth ${money(credits.reduce((s, c) => s + (c.amount ?? 0), 0))}.`,
    `- Open alerts: ${alerts.length} (${Object.entries(byType).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}).`,
    `- Items below par at the end: ${below}.`,
    food ? `- Food and drink bought: ${money(food.foodCost)} against ${money(food.sales)} of (made-up) sales = ${food.pct ?? "?"}%.` : "- Food cost could not be worked out.",
    "",
    "Read with care: the days were replayed one after another and moved back in time, and stock use was made up (18% of par a day), so the below-par and missed-count alerts are not a picture of the real kitchen.",
    "",
    "## Reading the invoices (the real reader, on printed PDFs)",
    "",
    ...(ocr.on
      ? [
          `- ${ocr.tried} invoices printed as PDFs in four layouts and sent to the reader; ${ocr.read} came back.`,
          `- Product lines read exactly right (code, description, quantity, price, amount): ${ocr.linesRight} of ${ocr.lines}.`,
          `- All checked fields (supplier, number, date, total, line count, lines, footer charges): ${ocr.fieldsRight} of ${ocr.fields}.`,
          `- Invoices with nothing misread: ${ocr.perfect} of ${ocr.read}.`,
          "- These PDFs were printed from the real orders, with clean type. Suppliers' own files (scans, photos, odd layouts) are the harder test.",
          ...(ocr.wrong.length ? ["", "Misreads:", "", ...ocr.wrong.map((w) => `- ${w}`)] : []),
        ]
      : ["- Not run: no reader key."]),
    "",
    ...(real.length ? ["## Suppliers' own invoice files", "", ...real.map((r) => `- ${r}`), ""] : []),
    "## Every scenario, on the real catalog",
    "",
    scenarios.length ? `${scenarios.filter((x) => x.ok).length} of ${scenarios.length} behaved as the rules say (${scenarioSeconds}s).` : "Not run.",
    "",
    ...[...new Set(scenarios.map((x) => x.group))].flatMap((g) => [`### ${g}`, "", ...scenarios.filter((x) => x.group === g).map((x) => `- ${x.ok ? "OK" : "**FAILED**"} — ${x.name}. ${x.detail}`), ""]),
    "## Speed on this catalog",
    "",
    ...timings,
    "",
    "## Invoices that were held, and why",
    "",
    ...(held.length ? held.slice(0, 40).map((h) => `- ${h}`) : ["- None."]),
    "",
    "Reasons, across all held lines:",
    "",
    ...Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${v} × ${k}`),
    "",
    "## Problems found",
    "",
    ...(problems.length ? problems.map((p) => `- ${p}`) : ["- None."]),
    "",
  ].join("\n");
  writeFileSync(path.join(DIR, "report.md"), report);
  console.log(report);

  await conn.end();
  await server.stop();
  await db.close();
}, 3_600_000);
