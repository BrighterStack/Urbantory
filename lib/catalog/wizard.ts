// The import wizard's rules, with no database in them: how another system's files become rows a
// person can check, what counts as "missing", and how the checked rows become the same import
// rows a spreadsheet gives. Old data has mistakes to clean, not copy, so anything worked out
// here (a pack size, a kind of item) is marked for a person to look at.

import { COST_GROUP_NAMES, countUnitName, type ImportRow } from "./import";
import { packSizeWarnings, parsePackSize } from "./pack-size";

export type CostGroupName = (typeof COST_GROUP_NAMES)[number];

export type StagedSupplier = {
  name: string;
  email: string | null;
  phone: string | null;
  orderMethod: "email" | "sms" | null;
  /** 0 = Sunday ... 6 = Saturday. */
  orderDays: number[];
  /** "HH:MM", 24 hour. */
  cutoffTime: string | null;
  minimumOrder: number | null;
};
export type StagedArea = { name: string };
export type StagedItem = {
  name: string;
  category: string;
  costGroup: CostGroupName;
  /** True while the kind is our guess and nobody has confirmed it. */
  groupGuessed: boolean;
  unit: string;
  par: number | null;
  min: number | null;
  /** Refs of the storage areas it is kept in. */
  areas: string[];
  onHand: number | null;
};
export type StagedProduct = {
  item: string;
  supplier: string;
  code: string | null;
  description: string;
  pack: string | null;
  unitsPerPack: number | null;
  price: number | null;
  pricedBy: "pack" | "weight";
  /** Why a person should look at this one. */
  check: string | null;
};
export type StagedRow =
  | { kind: "supplier"; ref: string; include: boolean; data: StagedSupplier }
  | { kind: "area"; ref: string; include: boolean; data: StagedArea }
  | { kind: "item"; ref: string; include: boolean; data: StagedItem }
  | { kind: "product"; ref: string; include: boolean; data: StagedProduct };

export type Staged = { rows: StagedRow[]; problems: string[] };

/** A first guess at what kind of thing a category holds. Always confirmed by a person in the wizard. */
export function guessCostGroup(...hints: (string | null | undefined)[]): CostGroupName {
  const text = hints.filter(Boolean).join(" ").toLowerCase();
  if (/paper|packag|plastic|disposable|to-?go|container/.test(text)) return "packaging";
  if (/suppl|clean|chemical|equipment|smallware|print|gift|monthly|office|uniform|linen|maintenance/.test(text)) return "supplies";
  if (/drink|beverage|soda|juice|coffee|tea\b|water|beer|wine|spirit|liquor|bar\b/.test(text)) return "beverage";
  return "food";
}

const clean = (v: unknown, max = 200): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const amount = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const emailOf = (v: unknown): string | null => {
  const first = clean(v).split(/[;,\s]+/).find((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  return first ? first.toLowerCase() : null;
};

/** "09:30 PM" -> "21:30". */
export function time24(v: unknown): string | null {
  const m = /^(\d{1,2}):(\d{2})\s*([ap]m)?$/i.exec(clean(v));
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (half === "pm" && h < 12) h += 12;
  if (half === "am" && h === 12) h = 0;
  return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
}

// ---- MarketMan ---------------------------------------------------------------------------

type Table = { fields: string[]; rows: unknown[][] };
const isTable = (v: unknown): v is Table =>
  !!v && typeof v === "object" && Array.isArray((v as Table).fields) && Array.isArray((v as Table).rows) && (v as Table).fields.every((f) => typeof f === "string");
const records = (t: Table): Record<string, unknown>[] => t.rows.filter(Array.isArray).map((r) => Object.fromEntries(t.fields.map((f, i) => [f, r[i]])));

export type MarketManFiles = { items?: Table; prices?: Table; vendors?: Record<string, unknown>[]; storage?: Record<string, unknown>[] };

/** Works out which MarketMan file a piece of JSON is, from what is in it (never from its name). */
export function sortMarketManFile(json: unknown, into: MarketManFiles): boolean {
  if (isTable(json)) {
    if (json.fields.includes("CatalogItemID")) into.prices = json;
    else if (json.fields.includes("ItemID") && json.fields.includes("Name")) into.items = json;
    else return false;
    return true;
  }
  if (Array.isArray(json) && json.length > 0 && json.every((x) => x && typeof x === "object")) {
    const first = json[0] as Record<string, unknown>;
    if (Array.isArray(first.items)) into.storage = json as Record<string, unknown>[];
    else if ("orderEmails" in first || "usedForOrders" in first) into.vendors = json as Record<string, unknown>[];
    else return false;
    return true;
  }
  return false;
}

/** How many count units come in one pack, worked out from the pack price and the price per unit. */
function unitsFromPrices(packPrice: number | null, unitPrice: number | null): { units: number; exact: boolean } | null {
  if (!packPrice || !unitPrice) return null;
  const raw = packPrice / unitPrice;
  if (!(raw >= 0.01 && raw <= 100000)) return null;
  const whole = Math.round(raw);
  // Per-unit prices are rounded to cents, so 16.99 / 0.70 = 24.27 means 24.
  if (whole >= 1 && Math.abs(raw - whole) / raw <= 0.03) return { units: whole, exact: Math.abs(raw - whole) / raw <= 0.005 };
  return { units: Math.round(raw * 1000) / 1000, exact: false };
}

export function fromMarketMan(files: MarketManFiles): Staged {
  const problems: string[] = [];
  if (!files.items) return { rows: [], problems: ["The items file is missing. Choose it together with the others."] };
  const rows: StagedRow[] = [];

  // Suppliers: from the vendor list, plus any name that only appears on an item or a price.
  const suppliers = new Map<string, StagedRow & { kind: "supplier" }>();
  const supplierGroup = new Map<string, string>();
  const supplierRef = (id: unknown, name: string) => (id != null && id !== "" ? `v${id}` : `n:${name.toLowerCase()}`);
  for (const v of files.vendors ?? []) {
    const name = clean(v.name, 120);
    if (!name) continue;
    const days = Array.isArray(v.orderDays) ? (v.orderDays as unknown[]).filter(Array.isArray) : [];
    const cutoffs = days.map((d) => time24((d as unknown[])[1])).filter((t): t is string => !!t);
    // One cutoff per supplier here: the earliest, so nobody is told an order can still go when it cannot.
    const cutoff = cutoffs.sort()[0] ?? null;
    const email = emailOf(v.orderEmails) ?? emailOf(v.email);
    const phone = clean(v.orderSms, 40) || clean(v.sms, 40) || clean(v.phone, 40) || null;
    const ref = supplierRef(v.id, name);
    supplierGroup.set(ref, clean(v.group));
    suppliers.set(ref, {
      kind: "supplier",
      ref,
      include: v.usedForOrders !== false,
      data: {
        name,
        email,
        phone,
        orderMethod: email ? "email" : clean(v.orderSms) ? "sms" : null,
        orderDays: [...new Set(days.map((d) => Number((d as unknown[])[0])).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
        cutoffTime: cutoff,
        minimumOrder: amount(v.minimum) || null,
      },
    });
  }
  const needSupplier = (id: unknown, rawName: unknown): string | null => {
    const name = clean(rawName, 120);
    if (!name) return null;
    const ref = supplierRef(id, name);
    if (!suppliers.has(ref)) {
      suppliers.set(ref, { kind: "supplier", ref, include: true, data: { name, email: null, phone: null, orderMethod: null, orderDays: [], cutoffTime: null, minimumOrder: null } });
    }
    return ref;
  };

  // Storage areas, and which items sit in each.
  const areasOf = new Map<string, string[]>();
  for (const a of files.storage ?? []) {
    const name = clean(a.name, 60);
    if (!name) continue;
    const ref = `a${a.id ?? name.toLowerCase()}`;
    rows.push({ kind: "area", ref, include: true, data: { name } });
    for (const id of Array.isArray(a.items) ? a.items : []) areasOf.set(String(id), [...(areasOf.get(String(id)) ?? []), ref]);
  }

  const prices = files.prices ? records(files.prices) : [];
  const pricesOf = new Map<string, Record<string, unknown>[]>();
  for (const p of prices) pricesOf.set(String(p.ItemID), [...(pricesOf.get(String(p.ItemID)) ?? []), p]);

  const names = new Set<string>();
  for (const i of records(files.items)) {
    const name = clean(i.Name, 160);
    const id = String(i.ItemID ?? "");
    if (!name || !id) continue;
    // Two items cannot share a name here. The later one is left for a person to rename or drop.
    const taken = names.has(name.toLowerCase());
    names.add(name.toLowerCase());
    const ref = `i${id}`;
    const areas = areasOf.get(id) ?? [];
    const own = pricesOf.get(id) ?? [];
    const firstSupplier = own.length ? supplierRef(own[0].VendorID, clean(own[0].VendorName)) : "";
    const category = clean(i.Category, 60);
    const par = amount(i.Par) || null;
    const counted = typeof i.LastCountDate === "string" && i.LastCountDate !== "";
    // Brought in by default only if the kitchen actually stocks it: it has a par, a shelf or a count.
    const stocked = par != null || areas.length > 0 || counted;
    rows.push({
      kind: "item",
      ref,
      include: stocked && !taken,
      data: {
        name,
        category,
        costGroup: guessCostGroup(category || supplierGroup.get(firstSupplier) || name),
        groupGuessed: true,
        unit: countUnitName(clean(i.ItemMeasureTypeName, 20) || "each"),
        par,
        min: amount(i.Min) || null,
        areas,
        onHand: counted ? amount(i.StockCount) : null,
      },
    });
    if (taken) problems.push(`"${name}" is in the file twice. The second one is left out until it is renamed.`);

    const unitPrice = amount(i.BOMPrice);
    for (const p of own) {
      const supplier = needSupplier(p.VendorID, p.VendorName);
      if (!supplier) continue;
      const price = amount(p.Price) || null;
      const description = clean(p.CatalogItemName, 200) || name;
      const fromOwn = unitsFromPrices(price, amount(p.PriceViewPerItem));
      // The item's own price per unit is one supplier's. With several suppliers it is only a hint:
      // taken when it lands on a whole pack, or near 1 for something sold by the lb, and always flagged.
      const hint = unitsFromPrices(price, unitPrice);
      const byWeight = own.length > 1 && !fromOwn && !!hint && !Number.isInteger(hint.units) && hint.units > 0.5 && hint.units < 2 && /^(lb|kg)$/.test(countUnitName(clean(i.ItemMeasureTypeName)));
      const fromItem = own.length === 1 ? hint : byWeight ? { units: 1, exact: false } : hint && Number.isInteger(hint.units) ? { units: hint.units, exact: false } : null;
      const written = parsePackSize(description);
      const readable = written && written.total > 1 && packSizeWarnings(description).length === 0 ? written.total : null;
      // Last resort: a pack size written in the product's name ("8 x 12"). Always for a person to check.
      const worked = fromOwn ?? fromItem ?? (readable ? { units: readable, exact: false, fromName: true } : null);
      let check: string | null = null;
      if (!worked) check = price == null ? "No price, and no pack size." : "No pack size.";
      else if ("fromName" in worked) check = "Pack size read from the name. Check it.";
      else if (!worked.exact) check = "Pack size worked out from the price. Check it.";
      else if (readable && Math.abs(readable - worked.units) / worked.units > 0.02) {
        check = `The name says ${readable} but the price says ${worked.units}. Check it.`;
      } else if (price == null) check = "No price.";
      rows.push({
        kind: "product",
        ref: `p${p.CatalogItemID ?? `${id}-${supplier}-${description}`}`.slice(0, 200),
        include: true,
        data: {
          item: ref,
          supplier,
          code: clean(p.BarcodeVendor, 60) || null,
          description,
          pack: null,
          unitsPerPack: worked?.units ?? null,
          price,
          pricedBy: byWeight ? "weight" : "pack",
          check,
        },
      });
    }
  }
  rows.push(...suppliers.values());
  return { rows, problems };
}

// ---- A spreadsheet ---------------------------------------------------------------------------

/** The rows of a checked spreadsheet, turned into wizard rows. */
export function fromSpreadsheet(input: ImportRow[]): Staged {
  const rows: StagedRow[] = [];
  const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const items = new Map<string, StagedRow & { kind: "item" }>();
  const seen = new Set<string>();
  for (const r of input) {
    const itemRef = `i:${key(r.item)}`.slice(0, 200);
    let item = items.get(itemRef);
    if (!item) {
      item = {
        kind: "item",
        ref: itemRef,
        include: true,
        data: { name: r.item, category: r.category ?? "", costGroup: r.costGroup, groupGuessed: false, unit: r.unit, par: r.par, min: r.min, areas: [], onHand: null },
      };
      items.set(itemRef, item);
      rows.push(item);
    }
    if (r.area) {
      const areaRef = `a:${key(r.area)}`.slice(0, 200);
      if (!seen.has(areaRef)) rows.push({ kind: "area", ref: areaRef, include: true, data: { name: r.area.trim().slice(0, 60) } });
      seen.add(areaRef);
      if (!item.data.areas.includes(areaRef)) item.data.areas.push(areaRef);
      if (r.onHand != null) item.data.onHand = r.onHand;
    }
    if (!r.supplier) continue;
    const supplierRef = `n:${key(r.supplier)}`.slice(0, 200);
    if (!seen.has(supplierRef)) {
      rows.push({ kind: "supplier", ref: supplierRef, include: true, data: { name: r.supplier, email: null, phone: null, orderMethod: null, orderDays: [], cutoffTime: null, minimumOrder: null } });
    }
    seen.add(supplierRef);
    const productRef = `p:${supplierRef}|${key(r.code ?? r.description ?? r.item)}|${itemRef}`.slice(0, 200);
    if (seen.has(productRef)) continue;
    seen.add(productRef);
    rows.push({
      kind: "product",
      ref: productRef,
      include: true,
      data: {
        item: itemRef,
        supplier: supplierRef,
        code: r.code,
        description: r.description ?? r.item,
        pack: r.pack,
        unitsPerPack: r.unitsPerPack,
        price: r.price,
        pricedBy: r.pricedBy,
        check: r.unitsPerPack == null ? "No pack size." : r.price == null ? "No price." : null,
      },
    });
  }
  return { rows, problems: [] };
}

// ---- What is missing ---------------------------------------------------------------------------

export function supplierMissing(s: StagedSupplier): string[] {
  const out: string[] = [];
  if (!s.email && !s.phone) out.push("an email or phone for orders");
  else if (!s.orderMethod) out.push("how orders are sent");
  else if (s.orderMethod === "email" && !s.email) out.push("an email for orders");
  else if (s.orderMethod === "sms" && !s.phone) out.push("a phone number for orders");
  if (s.orderDays.length === 0) out.push("order days");
  return out;
}

export function itemMissing(i: StagedItem, products: number): string[] {
  const out: string[] = [];
  if (i.groupGuessed) out.push("kind not confirmed");
  if (i.par == null) out.push("no par");
  if (i.areas.length === 0) out.push("no storage area");
  if (products === 0) out.push("no supplier");
  return out;
}

// ---- Into the catalog ---------------------------------------------------------------------------

export type Checked = {
  suppliers: { ref: string; data: StagedSupplier }[];
  areas: { ref: string; data: StagedArea }[];
  items: { ref: string; data: StagedItem }[];
  products: { ref: string; data: StagedProduct }[];
};

/**
 * The ticked rows as the import rows a spreadsheet would give, so both go through the same checks.
 * A product with no pack size cannot be ordered or matched to an invoice, so it is left out and counted.
 */
export function toImportRows(checked: Checked, options: { openingStock: boolean }): { rows: ImportRow[]; productsLeftOut: number } {
  const supplierName = new Map(checked.suppliers.map((s) => [s.ref, s.data.name.trim()]));
  const areaName = new Map(checked.areas.map((a) => [a.ref, a.data.name.trim()]));
  const productsOf = new Map<string, StagedProduct[]>();
  let productsLeftOut = 0;
  for (const p of checked.products) {
    if (!supplierName.has(p.data.supplier)) continue;
    if (p.data.unitsPerPack == null || !(p.data.unitsPerPack > 0)) {
      if (checked.items.some((i) => i.ref === p.data.item)) productsLeftOut += 1;
      continue;
    }
    productsOf.set(p.data.item, [...(productsOf.get(p.data.item) ?? []), p.data]);
  }
  const rows: ImportRow[] = [];
  for (const { ref, data: i } of checked.items) {
    const base = {
      item: i.name.trim(),
      costGroup: i.costGroup,
      category: i.category || null,
      unit: countUnitName(i.unit),
      par: i.par,
      min: i.min,
    };
    const areas = i.areas.map((a) => areaName.get(a)).filter((a): a is string => !!a);
    const none = { supplier: null, code: null, description: null, pack: null, unitsPerPack: null, pricedBy: "pack" as const, price: null };
    const products = productsOf.get(ref) ?? [];
    const lines: Omit<ImportRow, "line">[] = products.map((p) => ({
      ...base,
      supplier: supplierName.get(p.supplier)!,
      code: p.code,
      description: p.description,
      pack: p.pack,
      unitsPerPack: p.unitsPerPack,
      pricedBy: p.pricedBy,
      price: p.price,
    }));
    if (lines.length === 0) lines.push({ ...base, ...none });
    // The first line carries the first area (and the stock on the shelf); any other area gets a line of its own.
    if (areas[0]) Object.assign(lines[0], { area: areas[0], onHand: options.openingStock ? i.onHand : null });
    for (const extra of areas.slice(1)) lines.push({ ...base, ...none, area: extra, onHand: null });
    for (const l of lines) rows.push({ ...l, line: rows.length + 1 });
  }
  return { rows, productsLeftOut };
}
