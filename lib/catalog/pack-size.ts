// Reads pack sizes like "6 x 5 LB" or "12 EA" and flags ones that look wrong.
// The old data has errors to clean on import, not copy — for example an item
// invoiced by the dozen that was stored as "8.33 × 12 EA".

export type PackSize = {
  /** The numbers as written, e.g. [6, 5] for "6 x 5 LB". */
  counts: number[];
  /** Upper-cased unit, or null if none was written. */
  unit: string | null;
  /** All the numbers multiplied together. */
  total: number;
};

const PACK_PATTERN = /^\s*(\d+(?:\.\d+)?)\s*(?:[x×*]\s*(\d+(?:\.\d+)?))?\s*([a-z#]+)?\.?\s*$/i;

// Things you count one at a time; a fraction of these makes no sense in a pack.
const WHOLE_UNITS = new Set(["EA", "EACH", "CT", "PC", "PCS", "PK", "PACK", "DZ", "DOZ", "DOZEN", "CS", "CASE", "BAG", "BTL", "CAN"]);

export function parsePackSize(text: string | null | undefined): PackSize | null {
  if (!text) return null;
  const m = PACK_PATTERN.exec(text);
  if (!m) return null;
  const counts = [m[1], m[2]].filter((n): n is string => n !== undefined).map(Number);
  if (counts.some((n) => !(n > 0))) return null;
  return {
    counts,
    unit: m[3] ? m[3].toUpperCase() : null,
    total: counts.reduce((a, b) => a * b, 1),
  };
}

/** Reasons a person should look at this pack size before it is imported. Empty means it looks fine. */
export function packSizeWarnings(text: string | null | undefined): string[] {
  if (!text || !text.trim()) return ["No pack size"];
  const pack = parsePackSize(text);
  if (!pack) return [`Could not read pack size "${text.trim()}"`];

  const warnings: string[] = [];
  const countsThings = pack.unit === null || WHOLE_UNITS.has(pack.unit);
  if (countsThings && pack.counts.some((n) => !Number.isInteger(n))) {
    warnings.push(`"${text.trim()}" has a fraction of a whole unit — the pack size is probably wrong`);
  }
  return warnings;
}
