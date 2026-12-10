// A very small PDF writer, enough to print a supplier invoice as text. Used only by the rehearsal:
// each real order is printed as the invoice the supplier would send, and that PDF is then read by
// the app's own invoice reader, so the reading step is tested for real and not skipped.

export type PrintedLine = { code: string | null; description: string; pack: string | null; qty: number; unit: string; unitPrice: number; total: number };
export type PrintedInvoice = {
  supplier: string;
  address: string | null;
  phone: string | null;
  billTo: string;
  number: string;
  date: string; // YYYY-MM-DD
  lines: PrintedLine[];
  /** Charges that are not products: printed in the footer, outside the table. */
  extras: { label: string; type: "fee" | "freight" | "deposit" | "tax" | "discount"; amount: number }[];
  total: number;
};

const ascii = (s: string) => s.replace(/[^\x20-\x7E]/g, "?");
const esc = (s: string) => ascii(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}.` : s);
const left = (s: string, n: number) => cut(s, n).padEnd(n);
const right = (s: string, n: number) => cut(s, n).padStart(n);
const amount = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Text = { x: number; y: number; size: number; font: "F1" | "F2" | "F3"; text: string };

function build(pages: Text[][]): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) && objects.length;
  const fonts = [add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"), add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"), add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>")];
  const pagesId = objects.length + 1 + pages.length * 2;
  const kids: number[] = [];
  for (const page of pages) {
    const stream = page.map((t) => `BT /${t.font} ${t.size} Tf ${t.x} ${t.y} Td (${esc(t.text)}) Tj ET`).join("\n");
    const content = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${fonts[0]} 0 R /F2 ${fonts[1]} 0 R /F3 ${fonts[2]} 0 R >> >> >>`));
  }
  add(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/**
 * Prints the invoice. `style` changes the layout the way suppliers differ: where the code column
 * sits, what the columns are called, whether the unit price or the amount comes first.
 */
export function invoicePdf(inv: PrintedInvoice, style: number): Buffer {
  const s = ((style % 4) + 4) % 4;
  const head = [
    ["ITEM #", "DESCRIPTION", "PACK", "QTY", "U/M", "PRICE", "AMOUNT"],
    ["Qty", "UOM", "Product", "Description", "Pack Size", "Unit Price", "Ext Price"],
    ["CODE", "ITEM", "SIZE", "SHIPPED", "UNIT", "EACH", "TOTAL"],
    ["Description", "Pack", "Qty Shipped", "Unit", "Rate", "Amount", ""],
  ][s];
  const row = (l: PrintedLine | null) => {
    const c = l
      ? { code: l.code ?? "", d: l.description, p: l.pack ?? "", q: String(l.qty), u: l.unit, pr: amount(l.unitPrice), t: amount(l.total) }
      : null;
    if (s === 0 || s === 2) {
      const v = c ? [c.code, c.d, c.p, c.q, c.u, c.pr, c.t] : head;
      return `${left(v[0], 13)} ${left(v[1], 42)} ${left(v[2], 14)} ${right(v[3], 7)} ${left(v[4], 5)} ${right(v[5], 10)} ${right(v[6], 11)}`;
    }
    if (s === 1) {
      const v = c ? [c.q, c.u, c.code, c.d, c.p, c.pr, c.t] : head;
      return `${right(v[0], 6)} ${left(v[1], 5)} ${left(v[2], 13)} ${left(v[3], 42)} ${left(v[4], 14)} ${right(v[5], 10)} ${right(v[6], 11)}`;
    }
    const v = c ? [c.d, c.p, c.q, c.u, c.pr, c.t] : head;
    return `${left(v[0], 50)} ${left(v[1], 16)} ${right(v[2], 11)} ${left(v[3], 5)} ${right(v[4], 10)} ${right(v[5], 11)}`;
  };

  const pages: Text[][] = [];
  let page: Text[] = [];
  let y = 0;
  const start = (first: boolean) => {
    page = [];
    pages.push(page);
    y = 750;
    page.push({ x: 36, y, size: first ? 16 : 11, font: "F2", text: inv.supplier });
    if (first) {
      page.push({ x: 440, y, size: 16, font: "F2", text: s % 2 ? "Invoice" : "INVOICE" });
      y -= 16;
      if (inv.address) page.push({ x: 36, y, size: 9, font: "F1", text: inv.address });
      page.push({ x: 440, y, size: 10, font: "F1", text: `${s === 1 ? "Invoice No." : s === 2 ? "Inv #" : "Invoice Number:"} ${inv.number}` });
      y -= 12;
      if (inv.phone) page.push({ x: 36, y, size: 9, font: "F1", text: `Tel ${inv.phone}` });
      const [yy, mm, dd] = inv.date.split("-");
      page.push({ x: 440, y, size: 10, font: "F1", text: `${s === 3 ? "Invoice Date" : "Date"}: ${s === 2 ? `${yy}-${mm}-${dd}` : `${mm}/${dd}/${yy}`}` });
      y -= 26;
      page.push({ x: 36, y, size: 8, font: "F2", text: s === 1 ? "SOLD TO" : "BILL TO" });
      y -= 11;
      page.push({ x: 36, y, size: 10, font: "F1", text: inv.billTo });
      y -= 28;
    } else {
      page.push({ x: 440, y, size: 9, font: "F1", text: `Invoice ${inv.number} (continued)` });
      y -= 26;
    }
    page.push({ x: 36, y, size: 8, font: "F3", text: row(null) });
    y -= 4;
    page.push({ x: 36, y, size: 8, font: "F3", text: "-".repeat(108) });
    y -= 12;
  };
  start(true);
  // A name too long for its column runs on to a second line under it, as suppliers' invoices do.
  const width = s === 3 ? 50 : 42;
  const indent = s === 3 ? 0 : s === 1 ? 27 : 14;
  for (const l of inv.lines) {
    if (y < 82) start(false);
    const long = l.description.length > width;
    const breakAt = long ? Math.max(l.description.lastIndexOf(" ", width), 20) : width;
    page.push({ x: 36, y, size: 8, font: "F3", text: row(long ? { ...l, description: l.description.slice(0, breakAt) } : l) });
    y -= 12;
    if (long) {
      page.push({ x: 36, y: y + 2, size: 8, font: "F3", text: " ".repeat(indent) + l.description.slice(breakAt).trim().slice(0, 90) });
      y -= 10;
    }
  }
  if (y < 70 + 14 * (inv.extras.length + 3)) start(false);
  y -= 10;
  const foot = (label: string, value: number, bold = false) => {
    page.push({ x: 380, y, size: 10, font: bold ? "F2" : "F1", text: label });
    page.push({ x: 500, y, size: 10, font: bold ? "F2" : "F3", text: right(amount(value), 11) });
    y -= 14;
  };
  foot("Subtotal", Math.round(inv.lines.reduce((sum, l) => sum + l.total, 0) * 100) / 100);
  for (const e of inv.extras) foot(e.label, e.amount);
  foot(s === 0 ? "TOTAL DUE" : s === 1 ? "Invoice Total" : "Balance Due", inv.total, true);
  page.push({ x: 36, y: 40, size: 8, font: "F1", text: "Rehearsal copy printed from order data." });
  return build(pages);
}
