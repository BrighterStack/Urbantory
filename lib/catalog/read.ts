import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { ReadableType } from "../upload";

// Reads a photo or PDF of a price list, order guide or stock sheet into catalog rows.
// The reader only reports what is on the page. What it returns is turned into the same
// spreadsheet text a person would paste, so it goes through the same checks, and a person
// always looks it over before anything is imported.

const Row = z.object({
  item: z.string(),
  cost_group: z.enum(["food", "beverage", "packaging", "supplies"]),
  category: z.string().nullable(),
  count_unit: z.string().nullable(),
  par: z.number().nullable(),
  min: z.number().nullable(),
  supplier: z.string().nullable(),
  supplier_code: z.string().nullable(),
  supplier_description: z.string().nullable(),
  pack_size: z.string().nullable(),
  units_per_pack: z.number().nullable(),
  price: z.number().nullable(),
  priced_by: z.enum(["pack", "weight"]).nullable(),
});
const CatalogRead = z.object({ is_list: z.boolean(), rows: z.array(Row) });
export type CatalogRead = z.infer<typeof CatalogRead>;

const INSTRUCTIONS = `This is a photo or PDF of a restaurant's product list: a supplier price list, an order guide, a catalog page, an invoice or a stock sheet. Report one row per product, in the order printed, with exactly what is printed.

- item: a short plain name for the product (for example "Brioche Buns").
- cost_group: food, beverage, packaging (boxes, bags, cups, napkins) or supplies (cleaning, gloves, smallwares). This one you may judge from the product.
- category: only if the page groups products under a heading (Produce, Dairy and so on).
- count_unit: the unit a kitchen would count it in, only when the page makes it clear (each, lb, oz, case, bottle, gallon, bag, box, dozen, pack). Otherwise null.
- supplier: the company selling the products, if the page names it. The same for every row from that page.
- supplier_code: the supplier's product code, as printed.
- supplier_description: the product description as printed.
- pack_size: the pack size as printed (for example "6 x 5 LB" or "48 EA").
- units_per_pack: how many count units are in one pack, only when it follows plainly from the pack size and count unit. Otherwise null.
- price: the price as printed, without currency signs. priced_by: "weight" when the price is per lb, otherwise "pack".
- par and min: only if the page prints stock levels.
- Use null for anything that is not printed. Do not work out or guess missing numbers.
- If the page is not a product list at all, set is_list to false and return no rows.`;

export function catalogReaderConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/** Returns what was read, or null if the reader is not set up or could not read the file. */
export async function readCatalog(bytes: Buffer, contentType: ReadableType): Promise<CatalogRead | null> {
  if (!catalogReaderConfigured()) return null;
  const client = new Anthropic({ timeout: 150_000, maxRetries: 1 });
  const data = bytes.toString("base64");
  const file: Anthropic.ContentBlockParam =
    contentType === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
      : { type: "image", source: { type: "base64", media_type: contentType, data } };
  try {
    const response = await client.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      messages: [{ role: "user", content: [file, { type: "text", text: INSTRUCTIONS }] }],
      output_config: { format: zodOutputFormat(CatalogRead) },
    });
    if (response.stop_reason !== "end_turn") return null;
    return response.parsed_output ?? null;
  } catch (err) {
    // Never log the file or the key: only what kind of failure it was.
    if (err instanceof Anthropic.AuthenticationError) console.error("Catalog reader: the API key was refused.");
    else if (err instanceof Anthropic.RateLimitError) console.error("Catalog reader: rate limited.");
    else if (err instanceof Anthropic.APIError) console.error(`Catalog reader: API error ${err.status}.`);
    else console.error("Catalog reader failed.");
    return null;
  }
}

const HEADER = ["Item", "Cost group", "Category", "Count unit", "Par", "Min", "Supplier", "Supplier code", "Supplier description", "Pack size", "Units per pack", "Price", "Priced by"];

/** A cell that is safe in a spreadsheet: quoted when needed, and never starting a formula. */
function cell(value: string | number | null): string {
  if (value == null) return "";
  let s = String(value).replace(/[\r\n]+/g, " ").trim();
  if (/^[=+@]/.test(s)) s = `'${s}`;
  return /[",;\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The rows as the same spreadsheet text a person would paste into the import screen. */
export function catalogReadToCsv(read: CatalogRead): string {
  const lines = read.rows.map((r) =>
    [r.item, r.cost_group, r.category, r.count_unit, r.par, r.min, r.supplier, r.supplier_code, r.supplier_description, r.pack_size, r.units_per_pack, r.price, r.priced_by]
      .map(cell)
      .join(","),
  );
  return [HEADER.join(","), ...lines].join("\n") + "\n";
}
