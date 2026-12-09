import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

// Step 4: read every line of an invoice (PDF or photo) with Claude.
// The reader only reports what is printed. Matching, totals and prices are checked afterwards
// by plain code in rules.ts, so a misread is caught instead of trusted.

const Line = z.object({
  type: z.enum(["item", "fee", "freight", "deposit", "tax", "discount"]),
  code: z.string().nullable(),
  description: z.string(),
  pack: z.string().nullable(),
  qty: z.number().nullable(),
  unit: z.string().nullable(),
  unit_price: z.number().nullable(),
  line_total: z.number(),
});

const InvoiceRead = z.object({
  is_invoice: z.boolean(),
  supplier_name: z.string().nullable(),
  supplier_address: z.string().nullable(),
  supplier_phone: z.string().nullable(),
  invoice_number: z.string().nullable(),
  invoice_date: z.string().nullable(),
  subtotal: z.number().nullable(),
  tax: z.number().nullable(),
  total: z.number().nullable(),
  lines: z.array(Line),
});
export type InvoiceRead = z.infer<typeof InvoiceRead>;

const INSTRUCTIONS = `Read this supplier invoice for a restaurant and report exactly what is printed on it.

- supplier_name, supplier_address, supplier_phone: the company that issued the invoice (the seller), from the invoice itself. Not the restaurant being billed.
- invoice_date: as YYYY-MM-DD.
- lines: every product line, in order, with type "item". Give the supplier's product code if one is printed, the description as printed, the pack size if printed (for example "6 x 5 LB"), the quantity shipped (not the quantity ordered, when both are shown), the unit it is billed in (CS, EA, LB, DZ and so on), the unit price and the line total.
- Charges that are not products are their own lines with their own type: fee (fuel, delivery or service charges), freight, deposit (bottle or crate deposits), tax, discount. These are often in the footer outside the item table; include each one. A discount or credit has a negative line_total.
- If tax is printed, include it both as the tax field and as a line of type "tax".
- total: the final amount due on the invoice.
- Use null for anything that is not printed. Do not work out or guess missing numbers.
- If the document is not an invoice, set is_invoice to false and return no lines.`;

export const READABLE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export type ReadableType = (typeof READABLE_TYPES)[number];

export function readerConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/** Returns what was read, or null if the reader is not set up or could not read the file. */
export async function readInvoice(bytes: Buffer, contentType: ReadableType): Promise<InvoiceRead | null> {
  if (!readerConfigured()) return null;
  const client = new Anthropic();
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
      output_config: { format: zodOutputFormat(InvoiceRead) },
    });
    if (response.stop_reason !== "end_turn") return null;
    return response.parsed_output ?? null;
  } catch (err) {
    // Never log the file or the key: only what kind of failure it was.
    if (err instanceof Anthropic.AuthenticationError) console.error("Invoice reader: the API key was refused.");
    else if (err instanceof Anthropic.RateLimitError) console.error("Invoice reader: rate limited.");
    else if (err instanceof Anthropic.APIError) console.error(`Invoice reader: API error ${err.status}.`);
    else console.error("Invoice reader failed.");
    return null;
  }
}
