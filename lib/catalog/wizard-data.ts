// The import wizard's reads and writes. An upload is held in catalog_import / catalog_import_row
// while a person checks it; the catalog itself is only touched by finishImport, which sends the
// ticked rows through the same import the spreadsheet uses (so the same checks apply).

import { COST_GROUPS, UserError, importCatalog, listCountUnits, saveSupplier, type CostGroup, type ImportSummary } from "@/lib/data";
import type { Queryable } from "@/lib/db";
import { countUnitName } from "./import";
import { itemMissing, supplierMissing, toImportRows, type Staged, type StagedArea, type StagedItem, type StagedProduct, type StagedSupplier } from "./wizard";

async function rows<T>(q: Queryable, text: string, params: unknown[] = []): Promise<T[]> {
  return (await q.query(text, params)).rows as T[];
}

export const WIZARD_STEPS = ["suppliers", "kinds", "items", "products", "review"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
export const STEP_LABELS: Record<WizardStep, string> = { suppliers: "Suppliers", kinds: "Kinds", items: "Items", products: "Pack sizes", review: "Review" };
export const WIZARD_PAGE_SIZE = 40;
const MAX_ROWS = 8000;

export type ImportInfo = {
  id: string;
  source: "marketman" | "spreadsheet";
  status: "draft" | "done" | "discarded";
  progress: Partial<Record<WizardStep, boolean>>;
  createdAt: string;
  summary: (ImportSummary & { productsLeftOut?: number; suppliersKept?: number }) | null;
};

/** Holds an upload for checking. Nothing reaches the catalog here. */
export async function createImport(q: Queryable, locationId: string, source: ImportInfo["source"], staged: Staged): Promise<string> {
  if (staged.rows.length === 0) throw new UserError("Nothing in that upload could be used.");
  if (staged.rows.length > MAX_ROWS) throw new UserError("That is too much for one import. Split it and bring it in in parts.");
  const refs = new Set<string>();
  const unique = staged.rows.filter((r) => (refs.has(`${r.kind}|${r.ref}`) ? false : (refs.add(`${r.kind}|${r.ref}`), true)));
  const made = await rows<{ id: string }>(q, `insert into catalog_import (location_id, source) values ($1, $2) returning id`, [locationId, source]);
  const id = made[0]?.id;
  if (!id) throw new UserError("Only a buyer, manager or admin can import the catalog.");
  for (let i = 0; i < unique.length; i += 500) {
    await q.query(
      `insert into catalog_import_row (location_id, import_id, kind, ref, include, data)
       select $1, $2, x ->> 'kind', x ->> 'ref', (x ->> 'include')::boolean, x -> 'data' from jsonb_array_elements($3::jsonb) x`,
      [locationId, id, JSON.stringify(unique.slice(i, i + 500))],
    );
  }
  return id;
}

export async function getImport(q: Queryable, locationId: string, importId: string): Promise<ImportInfo | null> {
  const found = await rows<ImportInfo>(
    q,
    `select id, source, status, progress, created_at::text as "createdAt", summary from catalog_import where location_id = $1 and id = $2`,
    [locationId, importId],
  );
  return found[0] ?? null;
}

/** Imports started and not finished, newest first, so a person can pick one up again. */
export async function listDraftImports(q: Queryable, locationId: string): Promise<(ImportInfo & { items: number })[]> {
  return rows(
    q,
    `select i.id, i.source, i.status, i.progress, i.created_at::text as "createdAt", i.summary,
            (select count(*)::int from catalog_import_row r where r.import_id = i.id and r.kind = 'item' and r.include) as items
     from catalog_import i where i.location_id = $1 and i.status = 'draft' order by i.created_at desc limit 5`,
    [locationId],
  );
}

async function draft(q: Queryable, locationId: string, importId: string): Promise<ImportInfo> {
  const found = await getImport(q, locationId, importId);
  if (!found) throw new UserError("That import was not found.");
  if (found.status !== "draft") throw new UserError("That import is already finished.");
  return found;
}

async function markStep(q: Queryable, importId: string, step: WizardStep): Promise<void> {
  await q.query(`update catalog_import set progress = progress || jsonb_build_object($2::text, true) where id = $1`, [importId, step]);
}

type Row<T> = { id: string; ref: string; include: boolean; data: T };
const staged = <T>(q: Queryable, importId: string, kind: string, order = `lower(data ->> 'name')`) =>
  rows<Row<T>>(q, `select id, ref, include, data from catalog_import_row where import_id = $1 and kind = $2 order by ${order}`, [importId, kind]);

async function patch(q: Queryable, importId: string, kind: string, id: string, include: boolean, data: Record<string, unknown>): Promise<void> {
  await q.query(`update catalog_import_row set include = $4, data = data || $5::jsonb where import_id = $1 and kind = $2 and id = $3`, [importId, kind, id, include, JSON.stringify(data)]);
}

// ---- Suppliers ---------------------------------------------------------------------------

export type SupplierStepRow = Row<StagedSupplier> & { products: number; missing: string[]; alreadyHere: boolean };

export async function listStagedSuppliers(q: Queryable, locationId: string, importId: string): Promise<SupplierStepRow[]> {
  const list = await rows<Row<StagedSupplier> & { products: number; here: boolean }>(
    q,
    `select r.id, r.ref, r.include, r.data,
            (select count(*)::int from catalog_import_row p
              join catalog_import_row i on i.import_id = p.import_id and i.kind = 'item' and i.ref = p.data ->> 'item' and i.include
              where p.import_id = r.import_id and p.kind = 'product' and p.include and p.data ->> 'supplier' = r.ref) as products,
            exists (select 1 from supplier s where s.location_id = $2 and lower(s.name) = lower(r.data ->> 'name')) as here
     from catalog_import_row r where r.import_id = $1 and r.kind = 'supplier' order by lower(r.data ->> 'name')`,
    [importId, locationId],
  );
  return list.map(({ here, ...s }) => ({ ...s, alreadyHere: here, missing: supplierMissing(s.data) }));
}

export type SupplierEdit = { id: string; include: boolean } & StagedSupplier;

export async function saveStagedSuppliers(q: Queryable, locationId: string, importId: string, edits: SupplierEdit[]): Promise<void> {
  await draft(q, locationId, importId);
  for (const { id, include, ...s } of edits) {
    const name = s.name.trim().slice(0, 120);
    if (!name) throw new UserError("Every supplier needs a name.");
    const email = s.email?.trim().toLowerCase() || null;
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new UserError(`"${email}" is not an email address (${name}).`);
    if (s.cutoffTime && !/^\d{2}:\d{2}$/.test(s.cutoffTime)) throw new UserError(`The cutoff time for ${name} is not valid.`);
    await patch(q, importId, "supplier", id, include, {
      name,
      email,
      phone: s.phone?.trim().slice(0, 40) || null,
      orderMethod: s.orderMethod,
      orderDays: [...new Set(s.orderDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
      cutoffTime: s.cutoffTime || null,
      minimumOrder: s.minimumOrder != null && s.minimumOrder > 0 ? s.minimumOrder : null,
    });
  }
  await markStep(q, importId, "suppliers");
}

// ---- Kinds (cost group per category) and storage areas -----------------------------------------

export type KindRow = { category: string; items: number; costGroup: CostGroup; mixed: boolean; examples: string[] };

/** One line per category among the ticked items, with the kind most of its items have now. */
export async function listKinds(q: Queryable, importId: string): Promise<KindRow[]> {
  const list = await rows<{ category: string; group: CostGroup; n: number; examples: string[] }>(
    q,
    `select data ->> 'category' as category, data ->> 'costGroup' as "group", count(*)::int as n, (array_agg(data ->> 'name' order by lower(data ->> 'name')))[1:3] as examples
     from catalog_import_row where import_id = $1 and kind = 'item' and include group by 1, 2 order by 1, 3 desc`,
    [importId],
  );
  const out = new Map<string, KindRow>();
  for (const r of list) {
    const have = out.get(r.category);
    if (have) {
      have.items += r.n;
      have.mixed = true;
    } else out.set(r.category, { category: r.category, items: r.n, costGroup: r.group, mixed: false, examples: r.examples });
  }
  return [...out.values()];
}

export const listStagedAreas = (q: Queryable, importId: string) =>
  rows<Row<StagedArea> & { items: number }>(
    q,
    `select r.id, r.ref, r.include, r.data,
            (select count(*)::int from catalog_import_row i where i.import_id = r.import_id and i.kind = 'item' and i.include and i.data -> 'areas' ? r.ref) as items
     from catalog_import_row r where r.import_id = $1 and r.kind = 'area' order by lower(r.data ->> 'name')`,
    [importId],
  );

export async function saveKinds(
  q: Queryable,
  locationId: string,
  importId: string,
  input: { kinds: { category: string; costGroup: string; all: boolean }[]; areas: { id: string; include: boolean; name: string }[] },
): Promise<void> {
  await draft(q, locationId, importId);
  for (const k of input.kinds) {
    if (!COST_GROUPS.includes(k.costGroup as CostGroup)) throw new UserError("Choose food, beverage, packaging or supplies for every category.");
    // A category holding a mix of kinds is only set as a whole when asked. Otherwise its items keep
    // their own kinds and are confirmed one by one on the Items step.
    if (!k.all) continue;
    await q.query(
      `update catalog_import_row set data = data || jsonb_build_object('costGroup', $3::text, 'groupGuessed', false)
       where import_id = $1 and kind = 'item' and data ->> 'category' = $2`,
      [importId, k.category, k.costGroup],
    );
  }
  for (const a of input.areas) {
    const name = a.name.trim().slice(0, 60);
    if (!name) throw new UserError("Every storage area needs a name.");
    await patch(q, importId, "area", a.id, a.include, { name });
  }
  await markStep(q, importId, "kinds");
}

// ---- Items ---------------------------------------------------------------------------

export const ITEM_FILTERS = ["needs", "in", "out", "all"] as const;
export type ItemFilter = (typeof ITEM_FILTERS)[number];
export type ItemQuery = { filter: ItemFilter; search: string; category: string | null; page: number };
export type ItemStepRow = Row<StagedItem> & { products: number; missing: string[] };

const HAS_PRODUCT = `exists (select 1 from catalog_import_row p where p.import_id = r.import_id and p.kind = 'product' and p.include and p.data ->> 'item' = r.ref)`;
const NEEDS = `((r.data ->> 'groupGuessed')::boolean or r.data ->> 'par' is null or jsonb_array_length(r.data -> 'areas') = 0 or not ${HAS_PRODUCT})`;

function itemWhere(query: ItemQuery, params: unknown[]): string {
  const parts = [`r.import_id = $1`, `r.kind = 'item'`];
  if (query.filter === "in") parts.push(`r.include`);
  if (query.filter === "out") parts.push(`not r.include`);
  if (query.filter === "needs") parts.push(`r.include`, NEEDS);
  if (query.search) {
    params.push(`%${query.search.replace(/[%_\\]/g, "\\$&")}%`);
    parts.push(`r.data ->> 'name' ilike $${params.length}`);
  }
  if (query.category != null) {
    params.push(query.category);
    parts.push(`r.data ->> 'category' = $${params.length}`);
  }
  return parts.join(" and ");
}

export async function listStagedItems(q: Queryable, importId: string, query: ItemQuery): Promise<{ items: ItemStepRow[]; matching: number; categories: string[]; units: string[] }> {
  const params: unknown[] = [importId];
  const where = itemWhere(query, params);
  const matching = (await rows<{ n: number }>(q, `select count(*)::int as n from catalog_import_row r where ${where}`, params))[0]?.n ?? 0;
  const list = await rows<Row<StagedItem> & { products: number }>(
    q,
    `select r.id, r.ref, r.include, r.data,
            (select count(*)::int from catalog_import_row p where p.import_id = r.import_id and p.kind = 'product' and p.include and p.data ->> 'item' = r.ref) as products
     from catalog_import_row r where ${where} order by lower(r.data ->> 'name'), r.ref
     limit ${WIZARD_PAGE_SIZE} offset ${Math.max(0, query.page - 1) * WIZARD_PAGE_SIZE}`,
    params,
  );
  const categories = (await rows<{ c: string }>(q, `select distinct data ->> 'category' as c from catalog_import_row where import_id = $1 and kind = 'item' order by 1`, [importId])).map((r) => r.c);
  const units = (await rows<{ u: string }>(q, `select distinct data ->> 'unit' as u from catalog_import_row where import_id = $1 and kind = 'item' order by 1`, [importId])).map((r) => r.u);
  return { items: list.map((i) => ({ ...i, missing: i.include ? itemMissing(i.data, i.products) : [] })), matching, categories, units };
}

export type ItemEdit = { id: string; include: boolean; name: string; costGroup: string; unit: string; par: number | null; min: number | null; areas: string[] };

export async function saveStagedItems(q: Queryable, locationId: string, importId: string, edits: ItemEdit[]): Promise<void> {
  await draft(q, locationId, importId);
  const areaRefs = new Set((await staged<StagedArea>(q, importId, "area")).map((a) => a.ref));
  for (const e of edits) {
    const name = e.name.trim().slice(0, 160);
    if (!name) throw new UserError("Every item needs a name.");
    if (!COST_GROUPS.includes(e.costGroup as CostGroup)) throw new UserError(`Choose a kind for ${name}.`);
    const unit = countUnitName(e.unit).slice(0, 20);
    if (!unit) throw new UserError(`${name} needs a count unit (for example: each, lb, case).`);
    if (e.par != null && e.min != null && e.min > e.par) throw new UserError(`${name}: the minimum is above the par.`);
    await patch(q, importId, "item", e.id, e.include, {
      name,
      costGroup: e.costGroup,
      // Saving a ticked item is the person confirming its kind.
      ...(e.include ? { groupGuessed: false } : {}),
      unit,
      par: e.par != null && e.par > 0 ? e.par : null,
      min: e.min != null && e.min > 0 ? e.min : null,
      areas: e.areas.filter((a) => areaRefs.has(a)),
    });
  }
  await markStep(q, importId, "items");
}

/** Ticks or unticks every item the current search shows, across all its pages. */
export async function includeMatchingItems(q: Queryable, locationId: string, importId: string, query: ItemQuery, include: boolean): Promise<number> {
  await draft(q, locationId, importId);
  const params: unknown[] = [importId];
  const where = itemWhere(query, params);
  params.push(include);
  return (await rows(q, `update catalog_import_row r set include = $${params.length} where ${where} and r.include <> $${params.length} returning r.id`, params)).length;
}

// ---- Supplier products (pack sizes and prices) -------------------------------------------------

export type ProductStepRow = Row<StagedProduct> & { item: string; unit: string; supplier: string };
const PRODUCT_FROM = `from catalog_import_row p
  join catalog_import_row i on i.import_id = p.import_id and i.kind = 'item' and i.ref = p.data ->> 'item' and i.include
  join catalog_import_row s on s.import_id = p.import_id and s.kind = 'supplier' and s.ref = p.data ->> 'supplier' and s.include
  where p.import_id = $1 and p.kind = 'product'`;
const PRODUCT_NEEDS = `p.include and (p.data ->> 'unitsPerPack' is null or p.data ->> 'check' is not null)`;

export async function listStagedProducts(q: Queryable, importId: string, query: { needsOnly: boolean; page: number }): Promise<{ products: ProductStepRow[]; matching: number; needing: number }> {
  const extra = query.needsOnly ? ` and ${PRODUCT_NEEDS}` : "";
  const count = async (more: string) => (await rows<{ n: number }>(q, `select count(*)::int as n ${PRODUCT_FROM}${more}`, [importId]))[0]?.n ?? 0;
  const products = await rows<ProductStepRow>(
    q,
    `select p.id, p.ref, p.include, p.data, i.data ->> 'name' as item, i.data ->> 'unit' as unit, s.data ->> 'name' as supplier
     ${PRODUCT_FROM}${extra} order by lower(s.data ->> 'name'), lower(i.data ->> 'name'), p.ref
     limit ${WIZARD_PAGE_SIZE} offset ${Math.max(0, query.page - 1) * WIZARD_PAGE_SIZE}`,
    [importId],
  );
  return { products, matching: await count(extra), needing: await count(` and ${PRODUCT_NEEDS}`) };
}

export type ProductEdit = { id: string; include: boolean; code: string; unitsPerPack: number | null; price: number | null; pricedBy: string };

export async function saveStagedProducts(q: Queryable, locationId: string, importId: string, edits: ProductEdit[]): Promise<void> {
  await draft(q, locationId, importId);
  for (const e of edits) {
    const units = e.unitsPerPack != null && e.unitsPerPack > 0 ? e.unitsPerPack : null;
    const price = e.price != null && e.price > 0 ? e.price : null;
    await patch(q, importId, "product", e.id, e.include, {
      code: e.code.trim().slice(0, 60) || null,
      unitsPerPack: units,
      price,
      pricedBy: e.pricedBy === "weight" ? "weight" : "pack",
      // Saved by a person: the pack size is now theirs. Only what is still empty stays flagged.
      check: units == null ? "No pack size." : price == null ? "No price." : null,
    });
  }
  await markStep(q, importId, "products");
}

// ---- Review and finish ---------------------------------------------------------------------------

export type Review = {
  suppliers: number;
  suppliersAlreadyHere: number;
  suppliersMissing: { name: string; missing: string[] }[];
  areas: number;
  items: number;
  itemsLeftOut: number;
  itemsAlreadyHere: number;
  itemsUnconfirmed: number;
  itemsNoPar: number;
  itemsNoArea: number;
  itemsNoSupplier: number;
  products: number;
  productsNoPack: number;
  productsToCheck: number;
  withStock: number;
  newUnits: string[];
};

export async function reviewImport(q: Queryable, locationId: string, importId: string): Promise<Review> {
  const suppliers = (await listStagedSuppliers(q, locationId, importId)).filter((s) => s.include);
  const one = async <T>(text: string, params: unknown[] = [importId]) => (await rows<T>(q, text, params))[0];
  const items = await one<{ n: number; out: number; here: number; guessed: number; nopar: number; noarea: number; nosupplier: number; stock: number }>(
    `select count(*) filter (where r.include)::int as n, count(*) filter (where not r.include)::int as "out",
            count(*) filter (where r.include and exists (select 1 from item x where x.location_id = $2 and lower(x.name) = lower(r.data ->> 'name')))::int as here,
            count(*) filter (where r.include and (r.data ->> 'groupGuessed')::boolean)::int as guessed,
            count(*) filter (where r.include and r.data ->> 'par' is null)::int as nopar,
            count(*) filter (where r.include and jsonb_array_length(r.data -> 'areas') = 0)::int as noarea,
            count(*) filter (where r.include and not ${HAS_PRODUCT})::int as nosupplier,
            count(*) filter (where r.include and r.data ->> 'onHand' is not null and jsonb_array_length(r.data -> 'areas') > 0)::int as stock
     from catalog_import_row r where r.import_id = $1 and r.kind = 'item'`,
    [importId, locationId],
  );
  const products = await one<{ n: number; nopack: number; tocheck: number }>(
    `select count(*) filter (where p.include)::int as n, count(*) filter (where p.include and p.data ->> 'unitsPerPack' is null)::int as nopack,
            count(*) filter (where p.include and p.data ->> 'unitsPerPack' is not null and p.data ->> 'check' is not null)::int as tocheck ${PRODUCT_FROM}`,
  );
  const areas = (await listStagedAreas(q, importId)).filter((a) => a.include && a.items > 0).length;
  const allowed = new Set(await listCountUnits(q, locationId));
  const units = await rows<{ u: string }>(q, `select distinct data ->> 'unit' as u from catalog_import_row where import_id = $1 and kind = 'item' and include`, [importId]);
  return {
    suppliers: suppliers.length,
    suppliersAlreadyHere: suppliers.filter((s) => s.alreadyHere).length,
    suppliersMissing: suppliers.filter((s) => !s.alreadyHere && s.missing.length > 0).map((s) => ({ name: s.data.name, missing: s.missing })),
    areas,
    items: items?.n ?? 0,
    itemsLeftOut: items?.out ?? 0,
    itemsAlreadyHere: items?.here ?? 0,
    itemsUnconfirmed: items?.guessed ?? 0,
    itemsNoPar: items?.nopar ?? 0,
    itemsNoArea: items?.noarea ?? 0,
    itemsNoSupplier: items?.nosupplier ?? 0,
    products: products?.n ?? 0,
    productsNoPack: products?.nopack ?? 0,
    productsToCheck: products?.tocheck ?? 0,
    withStock: items?.stock ?? 0,
    newUnits: units.map((r) => countUnitName(r.u)).filter((u) => !allowed.has(u)),
  };
}

/**
 * Writes the ticked rows into the catalog. Suppliers that are new get the contact details from the
 * wizard; anything already in the catalog is left as it is. All or nothing: it runs in the caller's
 * transaction, so a refused row undoes the lot.
 */
export async function finishImport(q: Queryable, locationId: string, importId: string, options: { openingStock: boolean }): Promise<NonNullable<ImportInfo["summary"]>> {
  await draft(q, locationId, importId);
  const ticked = async <T>(kind: string) => (await staged<T>(q, importId, kind)).filter((r) => r.include);
  const suppliers = await ticked<StagedSupplier>("supplier");
  const items = await ticked<StagedItem>("item");
  if (items.length === 0) throw new UserError("No items are ticked to bring in.");
  if (items.some((i) => i.data.groupGuessed)) throw new UserError("Some items still have a kind nobody has confirmed. Set it on the Kinds step, or check them one by one on the Items step.");

  const existing = new Set((await rows<{ name: string }>(q, `select lower(name) as name from supplier where location_id = $1`, [locationId])).map((s) => s.name));
  let suppliersAdded = 0;
  for (const { data: s } of suppliers) {
    if (existing.has(s.name.trim().toLowerCase())) continue;
    const id = await saveSupplier(q, locationId, {
      name: s.name,
      email: s.email,
      phone: s.phone,
      orderMethod: s.orderMethod,
      orderDays: s.orderDays,
      cutoffTime: s.cutoffTime,
      minimumOrder: s.minimumOrder,
      active: true,
    });
    if (!id) throw new UserError("Only a buyer, manager or admin can import the catalog.");
    existing.add(s.name.trim().toLowerCase());
    suppliersAdded += 1;
  }

  const { rows: importRows, productsLeftOut } = toImportRows(
    { suppliers, areas: await ticked<StagedArea>("area"), items, products: await ticked<StagedProduct>("product") },
    options,
  );
  const done = await importCatalog(q, locationId, importRows);
  const summary = { ...done, suppliersAdded: done.suppliersAdded + suppliersAdded, suppliersKept: suppliers.length - suppliersAdded, productsLeftOut };
  await q.query(`update catalog_import set status = 'done', finished_at = now(), summary = $2::jsonb where id = $1`, [importId, JSON.stringify(summary)]);
  // The held copy has done its job.
  await q.query(`delete from catalog_import_row where import_id = $1`, [importId]);
  return summary;
}

export async function discardImport(q: Queryable, locationId: string, importId: string): Promise<void> {
  await draft(q, locationId, importId);
  await q.query(`delete from catalog_import_row where import_id = $1`, [importId]);
  await q.query(`update catalog_import set status = 'discarded', finished_at = now() where id = $1`, [importId]);
}
