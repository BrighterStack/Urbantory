import { matchSupplierCode, normalizeSupplierCode } from "@/lib/catalog/supplier-code";

// The money rules for invoices. Pure functions, no database, so every rule is tested on its own.
// This is where money errors happen: keep each rule small and covered by a test.

export const LINE_TYPES = ["item", "fee", "freight", "deposit", "tax", "discount"] as const;
export type LineType = (typeof LINE_TYPES)[number];

const cents = (n: number) => Math.round(n * 100);

// ---- Step 5: totals check ---------------------------------------------------

/** Lines + fees + tax must equal the invoice total, within 2 cents. */
export function totalsCheck(lineTotals: number[], invoiceTotal: number | null): { ok: boolean; sum: number; difference: number } {
  const sumCents = lineTotals.reduce((acc, n) => acc + cents(n), 0);
  if (invoiceTotal == null) return { ok: false, sum: sumCents / 100, difference: 0 };
  const diff = sumCents - cents(invoiceTotal);
  return { ok: Math.abs(diff) <= 2, sum: sumCents / 100, difference: diff / 100 };
}

// ---- Step 3: duplicate check ------------------------------------------------

export type InvoiceKey = { supplierId: string | null; invoiceNumber: string | null; invoiceDate: string | null; total: number | null };

export function normalizeInvoiceNumber(n: string | null): string {
  return (n ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+/, "");
}

/** Same supplier + invoice number, or same supplier + date + total. */
export function isDuplicate(a: InvoiceKey, b: InvoiceKey): boolean {
  if (!a.supplierId || a.supplierId !== b.supplierId) return false;
  const na = normalizeInvoiceNumber(a.invoiceNumber);
  if (na && na === normalizeInvoiceNumber(b.invoiceNumber)) return true;
  return (
    a.invoiceDate != null && a.invoiceDate === b.invoiceDate && a.total != null && b.total != null && cents(a.total) === cents(b.total)
  );
}

// ---- Step 6: match a line to a supplier item --------------------------------

export function normalizeDescription(s: string | null): string {
  return (s ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

// ---- Step 2: which supplier sent it ------------------------------------------

const COMPANY_WORDS = new Set(["LLC", "INC", "CORP", "CO", "COMPANY", "LTD", "THE", "DISTRIBUTION", "DISTRIBUTORS", "DISTRIBUTOR", "DIST", "SALES", "WHOLESALE"]);
const coreName = (s: string) => normalizeDescription(s).split(" ").filter((w) => !COMPANY_WORDS.has(w)).join("");

/**
 * The supplier whose name is printed on the invoice, or null when it is not clear. In order:
 * a printed name a person matched before, the same name, the same name ignoring spaces,
 * punctuation and company words ("R & L Goods Dist INC" = "RL Goods Dist. INC"), then one name
 * inside the other. More than one supplier at any step means a person chooses.
 */
export function matchSupplierName(printed: string | null, suppliers: { id: string; name: string; invoiceNames?: string[] }[]): string | null {
  const want = normalizeDescription(printed);
  if (!want) return null;
  const one = (hits: { id: string }[]) => (hits.length === 1 ? hits[0].id : null);
  const core = coreName(want);
  const steps: ((s: { name: string; invoiceNames?: string[] }) => boolean)[] = [
    (s) => (s.invoiceNames ?? []).some((n) => normalizeDescription(n) === want),
    (s) => normalizeDescription(s.name) === want,
    (s) => core.length >= 4 && coreName(s.name) === core,
    (s) => {
      const have = normalizeDescription(s.name);
      return have.length >= 4 && (want.includes(have) || have.includes(want));
    },
  ];
  for (const step of steps) {
    const hits = suppliers.filter(step);
    if (hits.length) return one(hits);
  }
  return null;
}

/**
 * For a line nothing matched: the existing products whose names look most alike, best first.
 * Suggestions only. A person still chooses; nothing is matched or created from this.
 */
export function closestProducts<T extends { description: string; itemName?: string | null }>(description: string | null, products: T[], limit = 3): T[] {
  const words = (s: string | null | undefined) => new Set(normalizeDescription(s ?? "").split(" ").filter((w) => w.length > 1 && !/^\d+$/.test(w)));
  const want = words(description);
  if (want.size === 0) return [];
  const score = (p: T) => {
    const have = new Set([...words(p.description), ...words(p.itemName)]);
    let shared = 0;
    for (const w of want) if (have.has(w)) shared += 1;
    return have.size === 0 ? 0 : shared / (want.size + have.size - shared);
  };
  return products
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s >= 0.25)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.p);
}

export type MatchCandidate = { id: string; code: string | null; description: string; packDescription: string | null };
export type MatchResult = { supplierItemId: string; how: "code" | "saved" | "name" } | null;

/**
 * 1. normalized supplier code, 2. a mapping a person saved earlier, 3. exact name (+ pack size when both have one).
 * More than one candidate at any step is "not confident": the line goes to review. So does a code
 * that points at one product while the printed name is exactly another's.
 */
export function matchLine(
  line: { code: string | null; description: string | null; pack?: string | null },
  candidates: MatchCandidate[],
  prefixes: string[],
  savedMappings: Map<string, string>,
): MatchResult {
  const byCode = new Map<string, string[]>();
  for (const c of candidates) {
    const n = normalizeSupplierCode(c.code);
    if (n) byCode.set(n, [...(byCode.get(n) ?? []), c.id]);
  }
  const hit = matchSupplierCode(line.code, byCode.keys(), prefixes);
  if (hit) {
    const ids = byCode.get(hit.code) ?? [];
    if (ids.length !== 1) return null;
    // The code says one product and the printed name is exactly another of this supplier's
    // products: old catalogs reuse codes. Not confident, so a person decides (and the answer is saved).
    const printed = normalizeDescription(line.description);
    const owner = candidates.find((c) => c.id === ids[0]);
    // "Exactly" allows for a long name cut short on the page: 20 or more characters that begin the other product's name and not this one's.
    const names = (c: MatchCandidate) => {
      const d = normalizeDescription(c.description);
      return d === printed || (printed.length >= 20 && d.startsWith(printed));
    };
    if (printed && owner && !names(owner) && candidates.some((c) => c.id !== ids[0] && names(c))) {
      const saved = savedMappings.get(mappingKey(line.code, line.description));
      return saved && candidates.some((c) => c.id === saved) ? { supplierItemId: saved, how: "saved" } : null;
    }
    return { supplierItemId: ids[0], how: "code" };
  }
  const saved = savedMappings.get(mappingKey(line.code, line.description));
  if (saved && candidates.some((c) => c.id === saved)) return { supplierItemId: saved, how: "saved" };

  const name = normalizeDescription(line.description);
  if (!name) return null;
  let hits = candidates.filter((c) => normalizeDescription(c.description) === name);
  const pack = normalizeDescription(line.pack ?? null);
  if (hits.length > 1 && pack) hits = hits.filter((c) => normalizeDescription(c.packDescription) === pack);
  return hits.length === 1 ? { supplierItemId: hits[0].id, how: "name" } : null;
}

/** The key a person's fix is saved under, so the same line matches by itself next time. */
export function mappingKey(code: string | null, description: string | null): string {
  const c = normalizeSupplierCode(code);
  return c ? `code:${c}` : `name:${normalizeDescription(description)}`;
}

// ---- Step 7: convert units --------------------------------------------------

const PACK_WORDS = new Set(["CASE", "CASES", "CS", "CA", "CSE", "PACK", "PK", "PKG", "BOX", "BX", "BAG", "BAGS", "BG", "SACK", "SK", "CTN", "CARTON", "TUB", "PAIL", "JUG", "DRUM"]);
const UNIT_ALIASES: Record<string, string> = {
  EA: "EACH", EACH: "EACH", PC: "EACH", PCS: "EACH", PIECE: "EACH", CT: "EACH", UNIT: "EACH",
  LB: "LB", LBS: "LB", POUND: "LB", POUNDS: "LB", "#": "LB",
  OZ: "OZ", OUNCE: "OZ", OUNCES: "OZ",
  GAL: "GAL", GALLON: "GAL", GALLONS: "GAL",
  DZ: "DOZEN", DOZ: "DOZEN", DOZEN: "DOZEN",
};
const canonicalUnit = (u: string | null) => {
  const up = (u ?? "").toUpperCase().replace(/[^A-Z#]/g, "");
  return UNIT_ALIASES[up] ?? up;
};

export type ConversionTarget = {
  unitsPerPack: number;
  /** The item's count units; the one with factor 1 is the base unit. */
  itemUnits: { unit: string; factor: number }[];
};

/**
 * Turn a billed quantity into the item's base count unit. Returns null when the unit is not
 * understood: the line then waits in review instead of guessing.
 * A blank unit means "packs", which is how most suppliers bill.
 */
export function convertToBase(qty: number | null, unit: string | null, t: ConversionTarget): number | null {
  if (qty == null || !Number.isFinite(qty)) return null;
  const u = canonicalUnit(unit);
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const own = t.itemUnits.find((iu) => canonicalUnit(iu.unit) === u);
  if (own) return round(qty * own.factor);
  if (u === "" || PACK_WORDS.has(u)) return t.unitsPerPack > 0 ? round(qty * t.unitsPerPack) : null;
  const baseUnit = canonicalUnit(t.itemUnits.find((iu) => iu.factor === 1)?.unit ?? null);
  if (u === "DOZEN" && baseUnit === "EACH") return round(qty * 12);
  if (u === "LB" && baseUnit === "OZ") return round(qty * 16);
  if (u === "OZ" && baseUnit === "LB") return round(qty / 16);
  // Billed by the piece for something not counted by the piece (a 6 lb tub billed as "1 PC"): the piece is the pack.
  if (u === "EACH" && baseUnit !== "EACH") return t.unitsPerPack > 0 ? round(qty * t.unitsPerPack) : null;
  return null;
}

// ---- Step 8: price check ----------------------------------------------------

/** The price in the same terms the catalog keeps it: per pack, or per lb for catch-weight items. */
export function comparablePrice(line: {
  pricedBy: "pack" | "weight";
  unit: string | null;
  unitPrice: number | null;
  lineTotal: number;
  convertedQty: number | null;
  unitsPerPack: number;
}): number | null {
  if (line.pricedBy === "weight") {
    return canonicalUnit(line.unit) === "LB" && line.unitPrice != null ? line.unitPrice : null;
  }
  if (!line.convertedQty || line.convertedQty <= 0 || line.unitsPerPack <= 0) return null;
  return Math.round((line.lineTotal / line.convertedQty) * line.unitsPerPack * 10000) / 10000;
}

export const DEFAULT_PRICE_JUMP_PCT = 10;

/** Flags a move (up or down) bigger than the threshold. No last price means nothing to compare. */
export function priceJump(newPrice: number | null, lastPrice: number | null, thresholdPct: number | null): { flagged: boolean; pct: number | null } {
  if (newPrice == null || lastPrice == null || lastPrice <= 0) return { flagged: false, pct: null };
  const pct = Math.round(((newPrice - lastPrice) / lastPrice) * 10000) / 100;
  return { flagged: Math.abs(pct) > (thresholdPct ?? DEFAULT_PRICE_JUMP_PCT), pct };
}

// ---- Step 9: three-way match ------------------------------------------------

export type ThreeWay = {
  status: "ok" | "billed_not_received" | "billed_more_than_received" | "billed_less_than_received" | "no_receipt";
  /** Quantity to ask the supplier to credit (same unit as the inputs). */
  creditQty: number;
};

/**
 * Billed vs. received (vs. ordered, for information). Quantities must be in the same unit:
 * packs normally, lb for catch-weight items. A refused line counts as nothing received.
 */
export function threeWayMatch(input: { billed: number; received: number | null; refused?: boolean; tolerance?: number }): ThreeWay {
  if (input.received == null) return { status: "no_receipt", creditQty: 0 };
  const received = input.refused ? 0 : input.received;
  const tolerance = input.tolerance ?? 0.001;
  const diff = Math.round((input.billed - received) * 10000) / 10000;
  if (Math.abs(diff) <= tolerance) return { status: "ok", creditQty: 0 };
  if (diff < 0) return { status: "billed_less_than_received", creditQty: 0 };
  return { status: received === 0 ? "billed_not_received" : "billed_more_than_received", creditQty: diff };
}

// ---- Step 10: who may post --------------------------------------------------

export type PostingMode = "auto_post_clean" | "approve_all" | "approve_above_amount";

/** Does this invoice need a manager's approval before it posts? */
export function needsApproval(mode: PostingMode, threshold: number | null, total: number, hasFlags: boolean): boolean {
  if (mode === "approve_all") return true;
  if (mode === "approve_above_amount") return hasFlags || total > (threshold ?? 0);
  return hasFlags;
}
