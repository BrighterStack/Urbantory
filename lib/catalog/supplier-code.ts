// Supplier codes are written differently on invoices and in catalogs.
// Real examples: "JUI-SDL1232" = "JUISDL1232", "029431" = "29431",
// and "BAZCN201" on an invoice = "ZCN201" in the catalog (supplier adds a "BA" prefix).

/** Upper-case, drop punctuation and spaces, drop leading zeros. Returns null for an empty code. */
export function normalizeSupplierCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^0+(?=.)/, "");
  return cleaned || null;
}

export type CodeMatch = { code: string; via: "exact" | "prefix" };

/**
 * Find an invoice code in a supplier's catalog codes (already normalized).
 * An exact match always wins. Only if there is none do we try removing the
 * supplier's known prefixes — and if that gives more than one answer we return
 * null, so the line goes to a person instead of being guessed.
 */
export function matchSupplierCode(
  invoiceCode: string | null | undefined,
  catalogCodes: Iterable<string>,
  knownPrefixes: readonly string[] = [],
): CodeMatch | null {
  const code = normalizeSupplierCode(invoiceCode);
  if (!code) return null;

  const catalog = catalogCodes instanceof Set ? (catalogCodes as Set<string>) : new Set(catalogCodes);
  if (catalog.has(code)) return { code, via: "exact" };

  const hits = new Set<string>();
  for (const rawPrefix of knownPrefixes) {
    const prefix = normalizeSupplierCode(rawPrefix);
    if (!prefix || !code.startsWith(prefix) || code.length === prefix.length) continue;
    const stripped = normalizeSupplierCode(code.slice(prefix.length));
    if (stripped && catalog.has(stripped)) hits.add(stripped);
  }
  if (hits.size !== 1) return null;
  return { code: [...hits][0], via: "prefix" };
}
