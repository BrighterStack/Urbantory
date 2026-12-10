// Reads a catalog spreadsheet (saved as CSV) into rows ready to import, and lists what is wrong
// with it. Nothing here touches the database. Old data has mistakes to clean, not copy, so a row
// that does not make sense is held back and explained instead of being guessed at.

import { packSizeWarnings, parsePackSize } from "./pack-size";

export const COST_GROUP_NAMES = ["food", "beverage", "packaging", "supplies"] as const;

export type ImportRow = {
  /** Line in the spreadsheet (the header is line 1). */
  line: number;
  item: string;
  costGroup: (typeof COST_GROUP_NAMES)[number];
  category: string | null;
  unit: string;
  par: number | null;
  min: number | null;
  /** Empty when the row only adds an item, with no supplier. */
  supplier: string | null;
  code: string | null;
  description: string | null;
  pack: string | null;
  unitsPerPack: number | null;
  pricedBy: "pack" | "weight";
  price: number | null;
  /** Storage area the item is kept in. A new name creates the area. */
  area?: string | null;
  /** Amount on the shelf now, in the count unit: becomes the item's opening count. Needs an area. */
  onHand?: number | null;
};

/** Other systems' short names for the same count unit. */
const UNIT_ALIASES: Record<string, string> = {
  ea: "each", "ea.": "each", pc: "each", pcs: "each", piece: "each", pieces: "each", unit: "each", units: "each", ct: "each",
  lbs: "lb", "lb.": "lb", pound: "lb", pounds: "lb", "#": "lb",
  ounce: "oz", ounces: "oz", "oz.": "oz",
  gal: "gallon", gallons: "gallon", "gal.": "gallon",
  cs: "case", cases: "case", "cs.": "case",
  dz: "dozen", doz: "dozen", "dz.": "dozen",
  pk: "pack", packs: "pack", btl: "bottle", bottles: "bottle", bags: "bag", boxes: "box", bx: "box",
  "fl oz": "fl-oz", floz: "fl-oz", "fl. oz": "fl-oz", liter: "l", litre: "l", liters: "l", lt: "l", ltr: "l",
  kilo: "kg", kilogram: "kg", kgs: "kg", gram: "g", grams: "g", quart: "qt", quarts: "qt", pint: "pt", pints: "pt", milliliter: "ml",
};
export function countUnitName(raw: string): string {
  const u = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return UNIT_ALIASES[u] ?? u;
}
export type ImportProblem = { line: number; message: string };
export type ParsedImport = { rows: ImportRow[]; problems: ImportProblem[]; warnings: ImportProblem[]; unknownColumns: string[] };

const COLUMNS: Record<string, string[]> = {
  item: ["item", "item name", "name", "inventory item", "product"],
  costGroup: ["cost group", "group", "type", "item type"],
  category: ["category"],
  unit: ["count unit", "unit", "uom", "base unit", "inventory unit"],
  par: ["par", "par level"],
  min: ["min", "minimum", "min level"],
  supplier: ["supplier", "supplier name", "vendor", "vendor name"],
  code: ["supplier code", "code", "sku", "item code", "catalog number", "vendor code", "product code"],
  description: ["supplier description", "description", "product name", "catalog name", "supplier item"],
  pack: ["pack", "pack size", "pack description", "purchase unit"],
  unitsPerPack: ["units per pack", "per pack", "pack qty", "pack quantity", "count units per pack"],
  price: ["price", "last price", "pack price", "cost", "purchase price"],
  area: ["storage area", "area", "storage", "location", "shelf area"],
  onHand: ["on hand", "onhand", "stock", "in stock", "opening stock", "stock count", "quantity on hand"],
  pricedBy: ["priced by", "price by"],
};

/** Splits CSV text into cells. Handles quotes, and commas, tabs or semicolons between cells. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = ["\t", ";", ","].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    out.push(row);
  }
  return out.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

const amount = (s: string): number | null | "bad" => {
  if (s === "") return null;
  const n = Number(s.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : "bad";
};

export function parseCatalogImport(text: string, maxRows = 2000): ParsedImport {
  const cells = parseCsv(text);
  const result: ParsedImport = { rows: [], problems: [], warnings: [], unknownColumns: [] };
  if (cells.length < 2) {
    result.problems.push({ line: 1, message: "The file needs a header line and at least one row." });
    return result;
  }
  const header = cells[0].map((h) => h.toLowerCase().replace(/[_\s]+/g, " ").trim());
  const at: Record<string, number> = {};
  header.forEach((h, i) => {
    const key = Object.keys(COLUMNS).find((k) => COLUMNS[k].includes(h));
    if (key && at[key] === undefined) at[key] = i;
    else if (h) result.unknownColumns.push(cells[0][i]);
  });
  for (const [key, label] of [["item", "Item"], ["unit", "Count unit"], ["costGroup", "Cost group"]] as const) {
    if (at[key] === undefined) result.problems.push({ line: 1, message: `There is no "${label}" column.` });
  }
  if (result.problems.length) return result;
  if (cells.length - 1 > maxRows) {
    result.problems.push({ line: 1, message: `That is more than ${maxRows} rows. Split the file and import it in parts.` });
    return result;
  }

  cells.slice(1).forEach((r, index) => {
    const line = index + 2;
    const get = (key: string) => (at[key] === undefined ? "" : (r[at[key]] ?? ""));
    const bad = (message: string) => result.problems.push({ line, message });
    const item = get("item");
    const unit = countUnitName(get("unit"));
    const onHand = amount(get("onHand"));
    const area = get("area") || null;
    const group = get("costGroup").toLowerCase();
    const par = amount(get("par"));
    const min = amount(get("min"));
    const price = amount(get("price"));
    const per = amount(get("unitsPerPack"));
    const supplier = get("supplier") || null;
    const pack = get("pack") || null;
    const before = result.problems.length;

    if (!item) bad("No item name.");
    if (!unit) bad("No count unit (for example: each, lb, case).");
    if (!COST_GROUP_NAMES.includes(group as never)) bad(`Cost group "${get("costGroup")}" must be food, beverage, packaging or supplies.`);
    if (par === "bad" || min === "bad") bad("Par and minimum must be numbers.");
    if (onHand === "bad") bad(`On hand "${get("onHand")}" is not a number.`);
    if (typeof onHand === "number" && !area) result.warnings.push({ line, message: `${item}: the on-hand amount needs a storage area to be counted in, so it was left out.` });
    if (price === "bad") bad(`Price "${get("price")}" is not a number.`);
    if (per === "bad" || per === 0) bad(`Units per pack "${get("unitsPerPack")}" must be a number above 0.`);

    let unitsPerPack = typeof per === "number" ? per : null;
    if (supplier && unitsPerPack == null && per !== "bad") {
      // Fall back to the written pack size only when it reads cleanly. "8.33 x 12 EA" does not.
      const size = parsePackSize(pack);
      if (size && packSizeWarnings(pack).length === 0) unitsPerPack = size.total;
      else bad(pack ? `Pack size "${pack}" does not look right. Add how many ${unit || "count units"} come in one pack.` : "No pack size. Add how many count units come in one pack.");
    } else if (supplier && pack) {
      for (const w of packSizeWarnings(pack)) result.warnings.push({ line, message: `${item}: ${w}` });
    }
    if (result.problems.length > before) return;

    const by = get("pricedBy").toLowerCase();
    result.rows.push({
      line,
      item,
      costGroup: group as ImportRow["costGroup"],
      category: get("category") || null,
      unit,
      par: par as number | null,
      min: min as number | null,
      supplier,
      code: get("code") || null,
      description: supplier ? get("description") || item : null,
      pack,
      unitsPerPack: supplier ? unitsPerPack : null,
      pricedBy: by === "weight" || by === "lb" ? "weight" : "pack",
      price: price as number | null,
      area,
      onHand: area ? (onHand as number | null) : null,
    });
  });
  return result;
}

export const IMPORT_TEMPLATE =
  "Item,Cost group,Category,Count unit,Par,Min,Supplier,Supplier code,Supplier description,Pack size,Units per pack,Price,Priced by,Storage area,On hand\n" +
  "Example Buns,food,Bakery,each,96,48,Example Bakery,BN-0412,Brioche bun 4in,8 x 12 EA,96,38.50,pack,Dry storage,120\n";
