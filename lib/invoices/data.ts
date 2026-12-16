import { COST_GROUPS, UserError, isUuid, saveItem, saveSupplierItem, type CostGroup } from "@/lib/data";
import type { Queryable } from "@/lib/db";
import { syncMarginAlerts } from "@/lib/recipes/data";
import type { InvoiceRead } from "./read";
import {
  LINE_TYPES,
  comparablePrice,
  convertToBase,
  isDuplicate,
  mappingKey,
  matchLine,
  matchSupplierName,
  needsApproval,
  normalizeDescription,
  priceJump,
  threeWayMatch,
  totalsCheck,
  type LineType,
  type PostingMode,
  closestProducts,
} from "./rules";

// Invoices: stored as read, then checked by the rules in rules.ts every time anything changes.
// Steps 2-7 hold the invoice until a person fixes it; steps 8-9 flag and continue.
// All functions run as the signed-in person, so the database decides who may do what.

async function rows<T>(q: Queryable, text: string, params: unknown[] = []): Promise<T[]> {
  return (await q.query(text, params)).rows as T[];
}

export type InvoiceStatus = "received" | "in_review" | "held" | "ready" | "posted" | "duplicate" | "rejected";
export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  received: "New",
  in_review: "In review",
  held: "Needs fixing",
  ready: "Ready to post",
  posted: "Posted",
  duplicate: "Duplicate",
  rejected: "Rejected",
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cleanDate = (d: string | null | undefined) => (d && DATE.test(d) && !Number.isNaN(Date.parse(d)) ? d : null);

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type NewInvoice = {
  read: InvoiceRead | null;
  file?: { name: string; contentType: string; bytes: Buffer } | null;
  /** Set when the invoice arrived by email: a key that makes each attachment unique, the sender and the subject. */
  email?: { key: string; from: string; subject: string } | null;
};

/** Stores an uploaded invoice (and what the reader saw, if anything), then runs the checks. */
export async function createInvoice(q: Queryable, locationId: string, input: NewInvoice): Promise<string> {
  const r = input.read;
  const id = (
    await rows<{ id: string }>(
      q,
      `insert into invoice (location_id, source, status, supplier_name_read, invoice_number, invoice_date, subtotal, tax, total, inbound_key, email_from, email_subject)
       values ($1, $8::public.invoice_source, 'in_review', $2, $3, $4::date, $5, $6, $7, $9, $10, $11) returning id`,
      [locationId, r?.supplier_name ?? null, r?.invoice_number?.trim() || null, cleanDate(r?.invoice_date), r?.subtotal ?? null, r?.tax ?? null, r?.total ?? null,
       input.email ? "email" : "upload", input.email?.key ?? null, input.email?.from ?? null, input.email?.subject ?? null],
    )
  )[0].id;

  if (input.file) {
    await q.query(
      `insert into invoice_file (invoice_id, location_id, file_name, content_type, bytes) values ($1, $2, $3, $4, $5)`,
      [id, locationId, input.file.name.slice(0, 200), input.file.contentType, input.file.bytes],
    );
  }
  let n = 0;
  for (const l of r?.lines ?? []) {
    n += 1;
    await q.query(
      `insert into invoice_line (location_id, invoice_id, line_number, line_type, raw_code, raw_description, pack_read, qty, unit, unit_price, line_total)
       values ($1, $2, $3, $4::public.invoice_line_type, $5, $6, $7, $8, $9, $10, $11)`,
      [locationId, id, n, l.type, l.code, l.description, l.pack, l.qty, l.unit, l.unit_price, l.line_total],
    );
  }
  await checkInvoice(q, locationId, id);
  return id;
}

// ---------------------------------------------------------------------------
// The checks (steps 2-9)
// ---------------------------------------------------------------------------

type InvoiceRow = {
  id: string;
  status: InvoiceStatus;
  supplierId: string | null;
  supplierNameRead: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  total: number | null;
  receiptId: string | null;
  duplicateOk: boolean;
};

const INVOICE_COLS = `i.id, i.status::text as status, i.supplier_id as "supplierId", i.supplier_name_read as "supplierNameRead",
  i.invoice_number as "invoiceNumber", to_char(i.invoice_date, 'YYYY-MM-DD') as "invoiceDate", i.total::float8 as total,
  i.receipt_id as "receiptId", i.duplicate_ok as "duplicateOk"`;

type LineRow = {
  id: string;
  lineType: LineType;
  code: string | null;
  description: string | null;
  pack: string | null;
  qty: number | null;
  unit: string | null;
  unitPrice: number | null;
  lineTotal: number;
  supplierItemId: string | null;
};

type Product = {
  /** This item's own price alert %, if it has one. */
  jumpPct: number | null;
  id: string;
  itemId: string;
  code: string | null;
  description: string;
  packDescription: string | null;
  unitsPerPack: number;
  pricedBy: "pack" | "weight";
  lastPrice: number | null;
  isCatchWeight: boolean;
  itemUnits: { unit: string; factor: number }[];
};

function productsOf(q: Queryable, locationId: string, supplierId: string): Promise<Product[]> {
  return rows<Product>(
    q,
    `select si.id, si.item_id as "itemId", si.supplier_code as code, si.description, si.pack_description as "packDescription",
            si.units_per_pack::float8 as "unitsPerPack", si.priced_by::text as "pricedBy", si.last_price::float8 as "lastPrice",
            it.is_catch_weight as "isCatchWeight", it.price_jump_pct::float8 as "jumpPct",
            coalesce((select json_agg(json_build_object('unit', u.unit, 'factor', u.to_base_factor::float8) order by u.position)
                      from item_unit u where u.item_id = it.id), '[]'::json) as "itemUnits"
     from supplier_item si join item it on it.id = si.item_id
     where si.location_id = $1 and si.supplier_id = $2 and si.active`,
    [locationId, supplierId],
  );
}

/**
 * Runs every check again and saves the result: which lines need a person, what is flagged,
 * and whether the invoice is held, ready, or a duplicate. Safe to run as often as needed.
 */
export async function checkInvoice(
  q: Queryable,
  locationId: string,
  invoiceId: string,
  chosenSupplierId?: string | null,
): Promise<InvoiceStatus | null> {
  const inv = (await rows<InvoiceRow>(q, `select ${INVOICE_COLS} from invoice i where i.location_id = $1 and i.id = $2`, [locationId, invoiceId]))[0];
  if (!inv) return null;
  if (inv.status === "posted" || inv.status === "rejected") return inv.status;

  const site = (
    await rows<{ mode: PostingMode; threshold: number | null; jumpPct: number | null }>(
      q,
      `select invoice_posting::text as mode, invoice_approval_threshold::float8 as threshold, price_jump_pct::float8 as "jumpPct"
       from location where id = $1`,
      [locationId],
    )
  )[0];
  const issues: string[] = [];

  // Step 2: identify the supplier. A person's choice wins; otherwise go by what the invoice itself says.
  if (chosenSupplierId) {
    const ok = await rows(q, `select 1 from supplier where location_id = $1 and id = $2`, [locationId, chosenSupplierId]);
    if (ok.length) {
      inv.supplierId = chosenSupplierId;
      // Remember how this supplier prints its name, so the next invoice is recognised without asking.
      const printed = inv.supplierNameRead?.trim().slice(0, 120);
      if (printed) {
        await q.query(
          `update supplier set invoice_names = invoice_names || $3::text
           where location_id = $1 and id = $2 and cardinality(invoice_names) < 20
             and lower(name) <> lower($3) and not (lower($3) = any (select lower(n) from unnest(invoice_names) n))`,
          [locationId, chosenSupplierId, printed],
        );
      }
    }
  }
  if (!inv.supplierId && inv.supplierNameRead) {
    const suppliers = await rows<{ id: string; name: string; invoiceNames: string[] }>(q, `select id, name, invoice_names as "invoiceNames" from supplier where location_id = $1 and active`, [locationId]);
    inv.supplierId = matchSupplierName(inv.supplierNameRead, suppliers);
  }
  if (!inv.supplierId) issues.push("Choose the supplier.");

  // Step 3: duplicate check (before the supplier is saved, so a true duplicate is marked instead of refused).
  if (inv.supplierId) {
    const others = await rows<InvoiceRow>(
      q,
      `select ${INVOICE_COLS} from invoice i
       where i.location_id = $1 and i.supplier_id = $2 and i.id <> $3 and i.status not in ('duplicate', 'rejected')`,
      [locationId, inv.supplierId, invoiceId],
    );
    const sameNumber = others.find((o) => isDuplicate({ ...inv, invoiceDate: null }, { ...o, invoiceDate: null }));
    const sameDayTotal = inv.duplicateOk ? undefined : others.find((o) => isDuplicate({ ...inv, invoiceNumber: null }, { ...o, invoiceNumber: null }));
    const dup = sameNumber ?? sameDayTotal;
    if (dup) {
      const why = sameNumber
        ? `This supplier already has invoice ${dup.invoiceNumber ?? ""}.`
        : `This supplier already has an invoice with the same date and total (${dup.invoiceNumber ?? "no number"}).`;
      await q.query(
        `update invoice set status = 'duplicate', hold_reason = $3, supplier_id = $4::uuid where location_id = $1 and id = $2`,
        [locationId, invoiceId, why, inv.supplierId],
      );
      return "duplicate";
    }
  }

  // A delivery chosen by hand must be this supplier's, submitted, and not already used by another invoice.
  if (inv.receiptId) {
    const ok = await rows<{ id: string }>(
      q,
      `select r.id from receipt r
       where r.id = $1 and r.location_id = $2 and r.supplier_id = $3 and r.status = 'submitted'
         and not exists (select 1 from invoice i where i.receipt_id = r.id and i.id <> $4 and i.status not in ('duplicate', 'rejected'))`,
      [inv.receiptId, locationId, inv.supplierId, invoiceId],
    );
    if (!ok[0]) inv.receiptId = null;
  }

  // Step 9 needs the delivery this invoice is for: link it when there is exactly one candidate.
  if (inv.supplierId && !inv.receiptId) {
    const candidates = await listReceiptCandidates(q, locationId, inv.supplierId, invoiceId, inv.invoiceDate);
    if (candidates.length === 1) inv.receiptId = candidates[0].id;
  }

  const lines = await rows<LineRow>(
    q,
    `select id, line_type::text as "lineType", raw_code as code, raw_description as description, pack_read as pack,
            qty::float8 as qty, unit, unit_price::float8 as "unitPrice", line_total::float8 as "lineTotal",
            supplier_item_id as "supplierItemId"
     from invoice_line where invoice_id = $1 order by line_number`,
    [invoiceId],
  );

  // Step 5: totals.
  if (lines.length === 0) issues.push("Add the invoice lines.");
  else if (inv.total == null) issues.push("Enter the invoice total.");
  else {
    const t = totalsCheck(lines.map((l) => l.lineTotal), inv.total);
    if (!t.ok) issues.push(`Lines add up to ${t.sum.toFixed(2)} but the invoice total is ${inv.total.toFixed(2)}.`);
  }

  const products = inv.supplierId ? await productsOf(q, locationId, inv.supplierId) : [];
  const supplier = inv.supplierId
    ? (await rows<{ prefixes: string[] }>(q, `select code_prefixes as prefixes from supplier where id = $1`, [inv.supplierId]))[0]
    : null;
  const saved = new Map(
    inv.supplierId
      ? (
          await rows<{ key: string; id: string }>(
            q,
            `select match_key as key, supplier_item_id as id from invoice_line_mapping where location_id = $1 and supplier_id = $2`,
            [locationId, inv.supplierId],
          )
        ).map((m) => [m.key, m.id] as const)
      : [],
  );
  const received = inv.receiptId
    ? await rows<{ supplierItemId: string; packs: number; weight: number | null; allRefused: boolean }>(
        q,
        `select supplier_item_id as "supplierItemId",
                sum(case when problem = 'refused' then 0 else qty_received end)::float8 as packs,
                sum(case when problem = 'refused' then 0 else actual_weight_lb end)::float8 as weight,
                bool_and(problem = 'refused') as "allRefused"
         from receipt_line where receipt_id = $1 group by supplier_item_id`,
        [inv.receiptId],
      )
    : [];

  // What is left of each delivered product as lines are matched, so the same product billed on
  // two lines cannot be matched twice against one delivery.
  const left = new Map(received.map((r) => [r.supplierItemId, { packs: r.packs ?? 0, weight: r.weight ?? 0 }]));

  let reviewCount = 0;
  let flagged = false;
  for (const l of lines) {
    let supplierItemId: string | null = null;
    let convertedQty: number | null = null;
    let reason: string | null = null;
    let pct: number | null = null;
    let priceFlagged = false;
    let threeWay: string | null = null;
    let creditQty: number | null = null;
    let creditAmount: number | null = null;

    if (l.lineType === "item") {
      // Step 6: match. A match a person already chose is kept as long as it is still this supplier's product.
      const kept = products.find((p) => p.id === l.supplierItemId);
      const product = kept ?? products.find((p) => p.id === matchLine(l, products, supplier?.prefixes ?? [], saved)?.supplierItemId);
      if (!product) reason = inv.supplierId ? "Not matched to a product." : "Choose the supplier first.";
      else {
        supplierItemId = product.id;
        // Step 7: convert to the item's count unit.
        convertedQty = convertToBase(l.qty, l.unit, product);
        if (convertedQty == null) reason = l.qty == null ? "Quantity is missing." : `Unit "${l.unit ?? ""}" is not understood for this product.`;
        else {
          // Step 8: price check against the last price paid.
          const price = comparablePrice({ ...product, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal, convertedQty });
          const jump = priceJump(price, product.lastPrice, product.jumpPct ?? site.jumpPct);
          pct = jump.pct;
          priceFlagged = jump.flagged;
          // Step 9: billed vs received.
          // An old catalog can hold the same product twice (same item, or the very same description and
          // pack). If the door received the twin, that is what this line is billing: comparing against
          // "nothing received" would raise a credit for goods that did arrive.
          const twin = received.some((r) => r.supplierItemId === product.id)
            ? null
            : products.find(
                (o) =>
                  o.id !== product.id &&
                  Math.abs(o.unitsPerPack - product.unitsPerPack) <= product.unitsPerPack * 0.01 &&
                  (o.itemId === product.itemId || normalizeDescription(o.description) === normalizeDescription(product.description)) &&
                  received.some((r) => r.supplierItemId === o.id),
              );
          const receivedAs = twin?.id ?? product.id;
          const got = received.find((r) => r.supplierItemId === receivedAs);
          const byWeight = product.isCatchWeight && got?.weight != null && got.weight > 0;
          const remaining = left.get(receivedAs) ?? { packs: 0, weight: 0 };
          const billedQty = byWeight ? convertedQty : convertedQty / product.unitsPerPack;
          const match = !inv.receiptId
            ? threeWayMatch({ billed: 0, received: null })
            : byWeight
              ? threeWayMatch({ billed: billedQty, received: remaining.weight, tolerance: 0.1 })
              : threeWayMatch({ billed: billedQty, received: remaining.packs });
          if (inv.receiptId) {
            if (byWeight) remaining.weight = Math.max(0, remaining.weight - billedQty);
            else remaining.packs = Math.max(0, remaining.packs - billedQty);
            left.set(receivedAs, remaining);
          }
          threeWay = match.status;
          if (match.creditQty > 0) {
            const billed = byWeight ? convertedQty : convertedQty / product.unitsPerPack;
            creditQty = match.creditQty;
            creditAmount = billed > 0 ? Math.round((l.lineTotal / billed) * match.creditQty * 100) / 100 : null;
          }
          if (priceFlagged || (match.status !== "ok" && match.status !== "no_receipt")) flagged = true;
        }
      }
      if (reason) reviewCount += 1;
    }
    await q.query(
      `update invoice_line set supplier_item_id = $2, converted_qty = $3, needs_review = $4, review_reason = $5,
              price_flagged = $6, price_change_pct = $7, three_way = $8, credit_qty = $9, credit_amount = $10
       where id = $1`,
      [l.id, supplierItemId, convertedQty, reason != null, reason, priceFlagged, pct, threeWay, creditQty, creditAmount],
    );
  }
  if (reviewCount > 0) issues.push(`${reviewCount} line${reviewCount === 1 ? " needs" : "s need"} fixing.`);
  if (inv.supplierId && !inv.receiptId) flagged = true; // nothing to compare against: a person should look

  const status: InvoiceStatus = issues.length ? "held" : "ready";
  const approval = needsApproval(site.mode, site.threshold, inv.total ?? 0, flagged);
  await q.query(
    `update invoice set status = $3::public.invoice_status, hold_reason = $4, supplier_id = $5, receipt_id = $6, needs_approval = $7
     where location_id = $1 and id = $2`,
    [locationId, invoiceId, status, issues.join(" ") || null, inv.supplierId, inv.receiptId, approval],
  );

  // Per-site setting: clean invoices post by themselves.
  if (status === "ready" && !approval && site.mode !== "approve_all") {
    await postInvoice(q, locationId, invoiceId);
    return "posted";
  }
  return status;
}

export type ReceiptCandidate = { id: string; receivedAt: string; receiverName: string | null; lineCount: number };

/** This supplier's submitted deliveries that no other invoice has claimed, near the invoice date. */
export function listReceiptCandidates(
  q: Queryable,
  locationId: string,
  supplierId: string,
  invoiceId: string,
  invoiceDate: string | null,
): Promise<ReceiptCandidate[]> {
  return rows<ReceiptCandidate>(
    q,
    `select r.id, to_char(r.received_at, 'Mon DD') as "receivedAt", r.receiver_name as "receiverName",
            (select count(*)::int from receipt_line rl where rl.receipt_id = r.id) as "lineCount"
     from receipt r
     where r.location_id = $1 and r.supplier_id = $2 and r.status = 'submitted'
       and not exists (select 1 from invoice i where i.receipt_id = r.id and i.id <> $3 and i.status not in ('duplicate', 'rejected'))
       and ($4::date is null or r.received_at::date between $4::date - 10 and $4::date + 10)
     order by r.received_at desc limit 20`,
    [locationId, supplierId, invoiceId, invoiceDate],
  );
}

export type AwaitedInvoice = {
  receiptId: string;
  supplierName: string;
  supplierEmail: string | null;
  supplierPhone: string | null;
  receivedOn: string;
  days: number;
  /** Past the location's own number of days to wait (Manage). */
  overdue: boolean;
  receiverName: string | null;
  orderId: string | null;
  orderTotal: number | null;
  /** An invoice from this supplier, dated near the delivery, that is not tied to any delivery: perhaps the missing one. */
  maybe: { id: string; number: string | null } | null;
};

/** Every delivery that was received but has no invoice yet, longest wait first. */
export function listAwaitedInvoices(q: Queryable, locationId: string): Promise<AwaitedInvoice[]> {
  return rows<AwaitedInvoice>(
    q,
    `select r.id as "receiptId", sp.name as "supplierName", sp.email as "supplierEmail", sp.phone as "supplierPhone",
            to_char(r.received_at at time zone l.timezone, 'Dy Mon FMDD') as "receivedOn",
            ((now() at time zone l.timezone)::date - (r.received_at at time zone l.timezone)::date)::int as days,
            r.received_at < now() - make_interval(days => l.invoice_reminder_days) as overdue,
            r.receiver_name as "receiverName", po.id as "orderId",
            (select sum(pl.qty_ordered * case when si.priced_by = 'weight' then coalesce(pl.unit_price, 0) * si.units_per_pack
                                             else coalesce(pl.unit_price, 0) end)
            from purchase_order_line pl join supplier_item si on si.id = pl.supplier_item_id
            where pl.purchase_order_id = po.id)::float8 as "orderTotal",
            (select json_build_object('id', i.id, 'number', i.invoice_number) from invoice i
              where i.location_id = r.location_id and i.supplier_id = r.supplier_id and i.receipt_id is null and i.status not in ('duplicate', 'rejected')
                and coalesce(i.invoice_date, i.created_at::date) between r.received_at::date - 10 and r.received_at::date + 10
              order by abs(coalesce(i.invoice_date, i.created_at::date) - r.received_at::date), i.created_at limit 1) as maybe
     from receipt r
     join supplier sp on sp.id = r.supplier_id
     join location l on l.id = r.location_id
     left join purchase_order po on po.id = r.purchase_order_id
     where r.location_id = $1 and r.status = 'submitted'
       and not exists (select 1 from invoice i where i.receipt_id = r.id and i.status not in ('duplicate', 'rejected'))
     order by r.received_at, r.id limit 300`,
    [locationId],
  );
}

// ---------------------------------------------------------------------------
// Fixing an invoice in review
// ---------------------------------------------------------------------------

export type HeaderInput = {
  supplierId: string | null;
  invoiceNumber: string;
  invoiceDate: string | null;
  total: number | null;
  receiptId: string | null;
};

async function editable(q: Queryable, locationId: string, invoiceId: string): Promise<void> {
  const inv = (await rows<{ status: InvoiceStatus }>(q, `select status::text as status from invoice where location_id = $1 and id = $2`, [locationId, invoiceId]))[0];
  if (!inv) throw new UserError("Invoice not found.");
  if (inv.status === "posted") throw new UserError("This invoice is posted and cannot be changed.");
  if (inv.status === "rejected") throw new UserError("This invoice was rejected.");
}

export async function saveInvoiceHeader(q: Queryable, locationId: string, invoiceId: string, input: HeaderInput): Promise<InvoiceStatus | null> {
  await editable(q, locationId, invoiceId);
  if (input.invoiceDate && !cleanDate(input.invoiceDate)) throw new UserError("Enter the invoice date.");
  if (input.total != null && !(Math.abs(input.total) < 1e9)) throw new UserError("Enter the invoice total.");
  // The supplier is set by the checks (after the duplicate check); the rest is saved here.
  // Back to "in review" first so a duplicate that was corrected is looked at fresh.
  const supplierId = isUuid(input.supplierId) ? input.supplierId : null;
  await q.query(
    `update invoice set status = 'in_review', supplier_id = null, invoice_number = $3, invoice_date = $4::date, total = $5, receipt_id = $6
     where location_id = $1 and id = $2`,
    [locationId, invoiceId, input.invoiceNumber.trim() || null, cleanDate(input.invoiceDate), input.total, isUuid(input.receiptId) ? input.receiptId : null],
  );
  return checkInvoice(q, locationId, invoiceId, supplierId);
}

export type LineInput = {
  id?: string | null;
  lineType: string;
  code: string;
  description: string;
  qty: number | null;
  unit: string;
  unitPrice: number | null;
  lineTotal: number | null;
  supplierItemId?: string | null;
};

/** Adds or corrects a line. Choosing the product by hand is remembered for next time. */
export async function saveInvoiceLine(q: Queryable, locationId: string, invoiceId: string, input: LineInput): Promise<InvoiceStatus | null> {
  await editable(q, locationId, invoiceId);
  if (!LINE_TYPES.includes(input.lineType as LineType)) throw new UserError("Choose what kind of line this is.");
  if (input.lineTotal == null) throw new UserError("Enter the line total.");
  const supplierItemId = input.lineType === "item" && isUuid(input.supplierItemId) ? input.supplierItemId : null;
  const values = [input.lineType, input.code.trim() || null, input.description.trim() || null, input.qty, input.unit.trim() || null, input.unitPrice, input.lineTotal, supplierItemId];

  if (input.id) {
    await q.query(
      `update invoice_line set line_type = $3::public.invoice_line_type, raw_code = $4, raw_description = $5, qty = $6, unit = $7,
              unit_price = $8, line_total = $9, supplier_item_id = $10
       where invoice_id = $1 and id = $2`,
      [invoiceId, input.id, ...values],
    );
  } else {
    await q.query(
      `insert into invoice_line (location_id, invoice_id, line_number, line_type, raw_code, raw_description, qty, unit, unit_price, line_total, supplier_item_id)
       values ($1, $2, (select coalesce(max(line_number), 0) + 1 from invoice_line where invoice_id = $2),
               $3::public.invoice_line_type, $4, $5, $6, $7, $8, $9, $10)`,
      [locationId, invoiceId, ...values],
    );
  }

  if (supplierItemId) {
    // Only remember it if the product really is this invoice's supplier's.
    await q.query(
      `insert into invoice_line_mapping (location_id, supplier_id, match_key, supplier_item_id, created_by)
       select $1, si.supplier_id, $3, si.id, (select auth.uid())
       from supplier_item si join invoice i on i.id = $4 and i.supplier_id = si.supplier_id
       where si.id = $2 and si.location_id = $1
       on conflict (location_id, supplier_id, match_key) do update set supplier_item_id = excluded.supplier_item_id`,
      [locationId, supplierItemId, mappingKey(input.code, input.description), invoiceId],
    );
  }
  return checkInvoice(q, locationId, invoiceId);
}

export type NewProductInput = {
  /** An item already in the catalog (for example the same thing bought from another supplier). Empty to add a new item. */
  itemId?: string | null;
  name: string;
  costGroup: string;
  /** The unit the new item is counted in. */
  unit: string;
  /** How many of that unit come in one pack as this supplier sells it. */
  unitsPerPack: number | null;
};

/**
 * An invoice line for something not in the catalog yet: add this supplier's product (and, if it
 * really is new, the item) from the line, then match the line to it. A person does this on the
 * review screen; nothing is created automatically. A new item starts unreviewed, so it does not
 * feed plate costs until someone has checked it on the item screen.
 */
export async function addProductFromLine(q: Queryable, locationId: string, invoiceId: string, lineId: string, input: NewProductInput): Promise<InvoiceStatus | null> {
  await editable(q, locationId, invoiceId);
  if (!isUuid(lineId)) throw new UserError("That line could not be found.");
  const line = (
    await rows<{ code: string | null; description: string | null; pack: string | null; lineType: string; supplierId: string | null }>(
      q,
      `select il.raw_code as code, il.raw_description as description, il.pack_read as pack, il.line_type::text as "lineType", i.supplier_id as "supplierId"
       from invoice_line il join invoice i on i.id = il.invoice_id
       where il.id = $1 and il.invoice_id = $2 and il.location_id = $3`,
      [lineId, invoiceId, locationId],
    )
  )[0];
  if (!line) throw new UserError("That line could not be found.");
  if (!line.supplierId) throw new UserError("Choose the supplier first.");
  if (line.lineType !== "item") throw new UserError("Only item lines can be added to the catalog.");
  if (input.unitsPerPack == null || !(input.unitsPerPack > 0)) throw new UserError("Enter how many come in one pack.");

  let itemId = isUuid(input.itemId) ? input.itemId : null;
  if (itemId) {
    const found = await rows(q, `select 1 from item where id = $1 and location_id = $2`, [itemId, locationId]);
    if (!found[0]) throw new UserError("That item could not be found.");
  } else {
    const name = input.name.trim();
    if (!name) throw new UserError("Give the new item a name, or pick the item it is the same as.");
    if (!(COST_GROUPS as readonly string[]).includes(input.costGroup)) throw new UserError("Choose food, beverage, packaging or supplies.");
    itemId = await saveItem(q, locationId, { name, costGroup: input.costGroup as CostGroup, units: [{ unit: input.unit.trim(), factor: 1 }], areaIds: [], reviewed: false });
    if (!itemId) throw new UserError("The item could not be added.");
  }
  const supplierItemId = await saveSupplierItem(q, locationId, {
    itemId,
    supplierId: line.supplierId,
    code: line.code,
    description: line.description?.trim() || input.name.trim() || "Product",
    packDescription: line.pack,
    unitsPerPack: input.unitsPerPack,
    pricedBy: "pack",
    price: null,
  });
  if (!supplierItemId) throw new UserError("The product could not be added.");
  await q.query(`update invoice_line set supplier_item_id = $3 where id = $1 and invoice_id = $2`, [lineId, invoiceId, supplierItemId]);
  await q.query(
    `insert into invoice_line_mapping (location_id, supplier_id, match_key, supplier_item_id, created_by)
     values ($1, $2, $3, $4, (select auth.uid()))
     on conflict (location_id, supplier_id, match_key) do update set supplier_item_id = excluded.supplier_item_id`,
    [locationId, line.supplierId, mappingKey(line.code, line.description), supplierItemId],
  );
  return checkInvoice(q, locationId, invoiceId);
}

export async function deleteInvoiceLine(q: Queryable, locationId: string, invoiceId: string, lineId: string): Promise<InvoiceStatus | null> {
  await editable(q, locationId, invoiceId);
  await q.query(`delete from invoice_line where invoice_id = $1 and id = $2 and location_id = $3`, [invoiceId, lineId, locationId]);
  return checkInvoice(q, locationId, invoiceId);
}

/** "Same date and total" was a coincidence: keep the invoice and check it again. */
export async function keepPossibleDuplicate(q: Queryable, locationId: string, invoiceId: string): Promise<InvoiceStatus | null> {
  const before = (await rows<{ supplierId: string | null }>(q, `select supplier_id as "supplierId" from invoice where location_id = $1 and id = $2 and status = 'duplicate'`, [locationId, invoiceId]))[0];
  if (!before) return null;
  await q.query(`update invoice set duplicate_ok = true, status = 'in_review', supplier_id = null where location_id = $1 and id = $2`, [locationId, invoiceId]);
  return checkInvoice(q, locationId, invoiceId, before.supplierId);
}

export async function rejectInvoice(q: Queryable, locationId: string, invoiceId: string): Promise<boolean> {
  const res = await rows(
    q,
    `update invoice set status = 'rejected' where location_id = $1 and id = $2 and status <> 'posted' returning id`,
    [locationId, invoiceId],
  );
  return res.length > 0;
}

// ---------------------------------------------------------------------------
// Step 10: post
// ---------------------------------------------------------------------------

/**
 * Posts a checked invoice: new prices go into the price history, anything billed but not
 * received becomes a credit, and the invoice is locked. The database refuses if the person
 * is not allowed to approve it.
 */
export async function postInvoice(q: Queryable, locationId: string, invoiceId: string): Promise<void> {
  const inv = (
    await rows<{ status: InvoiceStatus; supplierId: string | null; invoiceDate: string | null; receiptId: string | null }>(
      q,
      `select status::text as status, supplier_id as "supplierId", to_char(invoice_date, 'YYYY-MM-DD') as "invoiceDate", receipt_id as "receiptId"
       from invoice where location_id = $1 and id = $2 for update`,
      [locationId, invoiceId],
    )
  )[0];
  if (!inv) throw new UserError("Invoice not found.");
  if (inv.status !== "ready" || !inv.supplierId) throw new UserError("Fix the problems on this invoice before posting it.");

  const lines = await rows<{
    id: string;
    supplierItemId: string;
    unit: string | null;
    unitPrice: number | null;
    lineTotal: number;
    convertedQty: number;
    creditQty: number | null;
    creditAmount: number | null;
    pricedBy: "pack" | "weight";
    unitsPerPack: number;
    lastPrice: number | null;
  }>(
    q,
    `select il.id, il.supplier_item_id as "supplierItemId", il.unit, il.unit_price::float8 as "unitPrice", il.line_total::float8 as "lineTotal",
            il.converted_qty::float8 as "convertedQty", il.credit_qty::float8 as "creditQty", il.credit_amount::float8 as "creditAmount",
            si.priced_by::text as "pricedBy", si.units_per_pack::float8 as "unitsPerPack", si.last_price::float8 as "lastPrice"
     from invoice_line il join supplier_item si on si.id = il.supplier_item_id
     where il.invoice_id = $1 and il.line_type = 'item' order by il.line_number`,
    [invoiceId],
  );

  for (const l of lines) {
    const price = comparablePrice(l);
    if (price != null && price >= 0 && price !== l.lastPrice) {
      await q.query(
        `insert into price_history (location_id, supplier_item_id, price, effective_date, source, invoice_line_id)
         values ($1, $2, $3, coalesce($4::date, current_date), 'invoice', $5)`,
        [locationId, l.supplierItemId, price, inv.invoiceDate, l.id],
      );
      await q.query(
        `update supplier_item si set last_price = $2
         where si.id = $1 and si.location_id = $3
           -- Only when no later-dated invoice has already set the price: an older invoice posted late keeps its place in the history but does not become the current price.
           and not exists (select 1 from price_history ph where ph.supplier_item_id = si.id and ph.source = 'invoice' and ph.effective_date > coalesce($4::date, current_date))`,
        [l.supplierItemId, price, locationId, inv.invoiceDate],
      );
    }

    if (l.creditQty != null && l.creditQty > 0) {
      const amount = l.creditAmount;
      // A refused line already has a credit from the door: attach this invoice line to it instead of adding a second one.
      const existing = await rows<{ id: string }>(
        q,
        `update credit c set invoice_line_id = $1, amount = $2
         where c.id = (select c2.id from credit c2 join receipt_line rl on rl.id = c2.receipt_line_id
                       where rl.receipt_id = $3 and c2.invoice_line_id is null and c2.status <> 'void'
                         and (rl.supplier_item_id = $4
                              -- the same product listed twice in the catalog (see the twin rule in checkInvoice)
                              or exists (select 1 from supplier_item a join supplier_item b on b.id = $4
                                         where a.id = rl.supplier_item_id and abs(a.units_per_pack - b.units_per_pack) <= b.units_per_pack * 0.01
                                           and (a.item_id = b.item_id or lower(btrim(a.description)) = lower(btrim(b.description)))))
                       order by (rl.supplier_item_id = $4) desc limit 1)
         returning c.id`,
        [l.id, amount, inv.receiptId, l.supplierItemId],
      );
      if (existing.length === 0) {
        await q.query(
          `insert into credit (location_id, supplier_id, invoice_line_id, reason, qty, amount, created_by)
           values ($1, $2, $3, 'billed_not_received', $4, $5, (select auth.uid()))`,
          [locationId, inv.supplierId, l.id, l.creditQty, amount],
        );
      }
    }
  }
  await q.query(`update invoice set status = 'posted' where location_id = $1 and id = $2`, [locationId, invoiceId]);
}

// ---------------------------------------------------------------------------
// Reading for the screens
// ---------------------------------------------------------------------------

export type InvoiceListRow = {
  id: string;
  status: InvoiceStatus;
  supplierName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  total: number | null;
  holdReason: string | null;
  needsApproval: boolean;
  flagCount: number;
  createdAt: string;
};

/** Which invoices to list. "todo" is everything still waiting on someone; "posted" is the archive. */
export const INVOICE_VIEWS = ["todo", "posted", "set_aside", "all"] as const;
export type InvoiceView = (typeof INVOICE_VIEWS)[number];
export const INVOICE_PAGE_SIZE = 50;

export type InvoiceFilter = {
  /** Words to look for: supplier, invoice number, a product or code on a line, or an amount such as 104.78. */
  search?: string;
  view?: InvoiceView;
  supplierId?: string | null;
  /** Invoice dates, YYYY-MM-DD. An invoice with no date read yet is matched by the day it was added. */
  from?: string | null;
  to?: string | null;
  page?: number;
};

const VIEW_STATUSES: Record<InvoiceView, string[] | null> = {
  todo: ["received", "in_review", "held", "ready"],
  posted: ["posted"],
  set_aside: ["duplicate", "rejected"],
  all: null,
};

function invoiceWhere(locationId: string, f: InvoiceFilter): { where: string; values: unknown[] } {
  const term = (f.search ?? "").trim().replace(/[%_\\]/g, "").slice(0, 80);
  const amount = /^\$?\d{1,7}(\.\d{1,2})?$/.test(term) ? Number(term.replace("$", "")) : null;
  const supplier = f.supplierId && /^[0-9a-f-]{36}$/i.test(f.supplierId) ? f.supplierId : null;
  return {
    where: `i.location_id = $1
       and ($2::text[] is null or i.status::text = any($2))
       and ($3::uuid is null or i.supplier_id = $3)
       and ($4::date is null or coalesce(i.invoice_date, i.created_at::date) >= $4)
       and ($5::date is null or coalesce(i.invoice_date, i.created_at::date) <= $5)
       and ($6 = '' or coalesce(s.name, i.supplier_name_read, '') ilike '%' || $6 || '%'
            or coalesce(i.invoice_number, '') ilike '%' || $6 || '%'
            or ($7::numeric is not null and i.total = $7)
            or exists (select 1 from invoice_line il
                         left join supplier_item si on si.id = il.supplier_item_id
                         left join item it on it.id = si.item_id
                        where il.invoice_id = i.id
                          and (coalesce(il.raw_description, '') ilike '%' || $6 || '%' or coalesce(il.raw_code, '') ilike '%' || $6 || '%'
                               or coalesce(it.name, '') ilike '%' || $6 || '%' or ($7::numeric is not null and il.line_total = $7))))`,
    values: [locationId, VIEW_STATUSES[f.view ?? "all"], supplier, cleanDate(f.from), cleanDate(f.to), term, amount],
  };
}

/**
 * Invoices for the list, newest first (what needs attention first in the to-do view), one page at
 * a time. A plain string is taken as a search across every invoice.
 */
export function listInvoices(q: Queryable, locationId: string, filter: InvoiceFilter | string = {}): Promise<InvoiceListRow[]> {
  const f = typeof filter === "string" ? { search: filter } : filter;
  const { where, values } = invoiceWhere(locationId, f);
  const page = Math.max(1, Math.floor(f.page ?? 1));
  return rows<InvoiceListRow>(
    q,
    `select i.id, i.status::text as status, coalesce(s.name, i.supplier_name_read) as "supplierName", i.invoice_number as "invoiceNumber",
            to_char(i.invoice_date, 'Mon DD, YYYY') as "invoiceDate", i.total::float8 as total, i.hold_reason as "holdReason",
            i.needs_approval as "needsApproval", to_char(i.created_at, 'Mon DD') as "createdAt",
            (select count(*)::int from invoice_line il where il.invoice_id = i.id
              and (il.price_flagged or il.three_way in ('billed_not_received', 'billed_more_than_received'))) as "flagCount"
     from invoice i left join supplier s on s.id = i.supplier_id
     where ${where}
     order by case i.status when 'held' then 0 when 'in_review' then 0 when 'duplicate' then 1 when 'ready' then 2 when 'received' then 2 else 3 end,
              coalesce(i.invoice_date, i.created_at::date) desc, i.created_at desc
     limit ${INVOICE_PAGE_SIZE} offset $8`,
    [...values, (page - 1) * INVOICE_PAGE_SIZE],
  );
}

export type InvoiceCounts = { matching: number; total: number; todo: number; posted: number; setAside: number };

/** How many invoices match the filter and what they add up to, plus the size of each view for the tabs. */
export async function countInvoices(q: Queryable, locationId: string, filter: InvoiceFilter = {}): Promise<InvoiceCounts> {
  const { where, values } = invoiceWhere(locationId, filter);
  const m = (await rows<{ matching: number; total: number }>(
    q,
    `select count(*)::int as matching, coalesce(sum(i.total), 0)::float8 as total from invoice i left join supplier s on s.id = i.supplier_id where ${where}`,
    values,
  ))[0];
  const v = (await rows<{ todo: number; posted: number; setAside: number }>(
    q,
    `select count(*) filter (where status in ('received', 'in_review', 'held', 'ready'))::int as todo,
            count(*) filter (where status = 'posted')::int as posted,
            count(*) filter (where status in ('duplicate', 'rejected'))::int as "setAside"
     from invoice where location_id = $1`,
    [locationId],
  ))[0];
  return { ...m, ...v };
}

export type InvoiceLineView = {
  id: string;
  lineNumber: number;
  lineType: LineType;
  code: string | null;
  description: string | null;
  pack: string | null;
  qty: number | null;
  unit: string | null;
  unitPrice: number | null;
  lineTotal: number;
  supplierItemId: string | null;
  itemName: string | null;
  convertedQty: number | null;
  baseUnit: string | null;
  needsReview: boolean;
  reviewReason: string | null;
  priceFlagged: boolean;
  priceChangePct: number | null;
  threeWay: string | null;
  creditQty: number | null;
  /** For a line nothing matched: existing products that look alike. sameSupplier ones can be chosen for the line. */
  suggestions: { supplierItemId: string; itemId: string; label: string; sameSupplier: boolean }[];
};

export type InvoiceDetail = InvoiceListRow & {
  supplierId: string | null;
  supplierNameRead: string | null;
  invoiceDateIso: string | null;
  receiptId: string | null;
  hasFile: boolean;
  lines: InvoiceLineView[];
  products: { id: string; label: string }[];
  receipts: ReceiptCandidate[];
};

export async function getInvoice(q: Queryable, locationId: string, invoiceId: string): Promise<InvoiceDetail | null> {
  if (!isUuid(invoiceId)) return null;
  const head = (
    await rows<Omit<InvoiceDetail, "lines" | "products" | "receipts">>(
      q,
      `select i.id, i.status::text as status, coalesce(s.name, i.supplier_name_read) as "supplierName", i.invoice_number as "invoiceNumber",
              to_char(i.invoice_date, 'Mon DD, YYYY') as "invoiceDate", to_char(i.invoice_date, 'YYYY-MM-DD') as "invoiceDateIso",
              i.total::float8 as total, i.hold_reason as "holdReason", i.needs_approval as "needsApproval",
              to_char(i.created_at, 'Mon DD') as "createdAt", 0 as "flagCount", i.supplier_id as "supplierId",
              i.supplier_name_read as "supplierNameRead", i.receipt_id as "receiptId",
              exists (select 1 from invoice_file f where f.invoice_id = i.id) as "hasFile"
       from invoice i left join supplier s on s.id = i.supplier_id
       where i.location_id = $1 and i.id = $2`,
      [locationId, invoiceId],
    )
  )[0];
  if (!head) return null;

  const lines = await rows<Omit<InvoiceLineView, "suggestions">>(
    q,
    `select il.id, il.line_number as "lineNumber", il.line_type::text as "lineType", il.raw_code as code, il.raw_description as description,
            il.pack_read as pack, il.qty::float8 as qty, il.unit, il.unit_price::float8 as "unitPrice", il.line_total::float8 as "lineTotal",
            il.supplier_item_id as "supplierItemId", it.name as "itemName", il.converted_qty::float8 as "convertedQty",
            (select u.unit from item_unit u where u.item_id = it.id order by u.position limit 1) as "baseUnit",
            il.needs_review as "needsReview", il.review_reason as "reviewReason", il.price_flagged as "priceFlagged",
            il.price_change_pct::float8 as "priceChangePct", il.three_way as "threeWay", il.credit_qty::float8 as "creditQty"
     from invoice_line il
     left join supplier_item si on si.id = il.supplier_item_id
     left join item it on it.id = si.item_id
     where il.invoice_id = $1 order by il.line_number`,
    [invoiceId],
  );
  const products = head.supplierId
    ? await rows<{ id: string; label: string }>(
        q,
        `select si.id, it.name || ' — ' || si.description || coalesce(' (' || si.supplier_code || ')', '') as label
         from supplier_item si join item it on it.id = si.item_id
         where si.location_id = $1 and si.supplier_id = $2 and si.active order by it.name`,
        [locationId, head.supplierId],
      )
    : [];
  const receipts = head.supplierId ? await listReceiptCandidates(q, locationId, head.supplierId, invoiceId, null) : [];
  // Step 6, new items: suggest the closest existing products first, including the same product from another supplier.
  const unmatched = lines.some((l) => l.lineType === "item" && !l.supplierItemId);
  const catalog = unmatched
    ? await rows<{ id: string; itemId: string; supplierId: string; supplierName: string; description: string; itemName: string }>(
        q,
        `select si.id, si.item_id as "itemId", si.supplier_id as "supplierId", sp.name as "supplierName", si.description, it.name as "itemName"
         from supplier_item si join item it on it.id = si.item_id and it.active join supplier sp on sp.id = si.supplier_id
         where si.location_id = $1 and si.active`,
        [locationId],
      )
    : [];
  const withSuggestions: InvoiceLineView[] = lines.map((l) => ({
    ...l,
    suggestions:
      l.lineType === "item" && !l.supplierItemId
        ? closestProducts(l.description, catalog).map((c) => ({
            supplierItemId: c.id,
            itemId: c.itemId,
            sameSupplier: c.supplierId === head.supplierId,
            label: c.supplierId === head.supplierId ? `${c.itemName} — ${c.description}` : `${c.itemName} (bought from ${c.supplierName})`,
          }))
        : [],
  }));
  return {
    ...head,
    flagCount: lines.filter((l) => l.priceFlagged || l.threeWay === "billed_not_received" || l.threeWay === "billed_more_than_received").length,
    lines: withSuggestions,
    products,
    receipts,
  };
}

/** Keep a PDF or photo with an invoice that has none yet (one that was typed in). It is stored, not read. */
export async function attachInvoiceFile(q: Queryable, locationId: string, invoiceId: string, file: { name: string; contentType: string; bytes: Buffer }): Promise<void> {
  if (!isUuid(invoiceId)) throw new UserError("Invoice not found.");
  const res = await q.query(
    `insert into invoice_file (invoice_id, location_id, file_name, content_type, bytes)
     select i.id, i.location_id, $3, $4, $5 from invoice i
     where i.id = $1 and i.location_id = $2 and not exists (select 1 from invoice_file f where f.invoice_id = i.id)
     returning invoice_id`,
    [invoiceId, locationId, file.name.slice(0, 200), file.contentType, file.bytes],
  );
  if (res.rows.length === 0) throw new UserError("This invoice already has its original.");
}

export async function getInvoiceFile(q: Queryable, locationId: string, invoiceId: string): Promise<{ contentType: string; bytes: Buffer; name: string | null } | null> {
  if (!isUuid(invoiceId)) return null;
  const f = (
    await rows<{ contentType: string; bytes: Buffer | Uint8Array; name: string | null }>(
      q,
      `select content_type as "contentType", bytes, file_name as name from invoice_file where location_id = $1 and invoice_id = $2`,
      [locationId, invoiceId],
    )
  )[0];
  return f ? { ...f, bytes: Buffer.from(f.bytes) } : null;
}

// ---------------------------------------------------------------------------
// Credits and alerts
// ---------------------------------------------------------------------------

export type CreditRow = {
  id: string;
  supplierName: string;
  reason: string;
  status: "open" | "requested" | "received" | "void";
  qty: number | null;
  amount: number | null;
  what: string | null;
  note: string | null;
  createdAt: string;
};

export function listCredits(q: Queryable, locationId: string): Promise<CreditRow[]> {
  return rows<CreditRow>(
    q,
    `select c.id, s.name as "supplierName", c.reason::text as reason, c.status::text as status, c.qty::float8 as qty,
            c.amount::float8 as amount, c.note, to_char(c.created_at, 'Mon DD') as "createdAt",
            coalesce(il.raw_description, (select si.description from receipt_line rl join supplier_item si on si.id = rl.supplier_item_id
                                          where rl.id = c.receipt_line_id)) as what
     from credit c join supplier s on s.id = c.supplier_id left join invoice_line il on il.id = c.invoice_line_id
     where c.location_id = $1
     order by case c.status when 'open' then 0 when 'requested' then 1 else 2 end, c.created_at desc limit 200`,
    [locationId],
  );
}

export const MANUAL_CREDIT_REASONS = ["short", "damaged", "wrong_item", "substitution", "price", "other"] as const;

/**
 * A credit added by hand: something arrived damaged or wrong, or a price was not what was agreed.
 * (Refused deliveries and billed-not-received lines get their credits automatically.)
 */
export async function addCredit(
  q: Queryable,
  locationId: string,
  input: { supplierId: string; reason: string; amount: number | null; qty?: number | null; note: string },
): Promise<string> {
  if (!isUuid(input.supplierId)) throw new UserError("Choose the supplier.");
  if (!(MANUAL_CREDIT_REASONS as readonly string[]).includes(input.reason)) throw new UserError("Choose a reason.");
  if (input.amount == null || !(input.amount > 0) || !(input.amount < 1e7)) throw new UserError("Enter the amount the supplier owes back.");
  if (input.qty != null && !(input.qty >= 0 && input.qty < 1e7)) throw new UserError("Enter a valid quantity.");
  const note = input.note.trim().slice(0, 500);
  if (!note) throw new UserError("Add a short note saying what the credit is for.");
  const saved = await rows<{ id: string }>(
    q,
    `insert into credit (location_id, supplier_id, reason, qty, amount, note, created_by)
     select $1, s.id, $3::public.credit_reason, $4, $5, $6, (select auth.uid())
     from supplier s where s.id = $2 and s.location_id = $1 returning id`,
    [locationId, input.supplierId, input.reason, input.qty ?? null, Math.round(input.amount * 100) / 100, note],
  );
  if (!saved[0]) throw new UserError("Choose the supplier.");
  return saved[0].id;
}

export async function setCreditStatus(q: Queryable, locationId: string, creditId: string, status: string): Promise<boolean> {
  if (!["open", "requested", "received", "void"].includes(status) || !isUuid(creditId)) return false;
  const res = await rows(q, `update credit set status = $3::public.credit_status where location_id = $1 and id = $2 returning id`, [locationId, creditId, status]);
  return res.length > 0;
}

export const ALERT_TITLE: Record<string, string> = {
  price_jump: "Price jump",
  below_par: "Below par",
  order_not_received: "Order not received",
  shortage: "Short delivery",
  warm_delivery: "Cold food arrived warm",
  invoice_held: "Invoice needs fixing",
  receipt_missing_invoice: "Delivery with no invoice",
  missed_count: "Missed count",
  count_gap: "Count does not match",
  margin_below_target: "Margin below target",
};

export type AlertRow = { id: string; type: string; payload: Record<string, unknown>; createdAt: string; resolved: boolean };

/**
 * Raise (and close) the alerts that depend on the clock or on stock: late orders, deliveries with
 * no invoice, missed counts, items below minimum. Safe to call as often as you like.
 */
export async function raiseDueAlerts(q: Queryable, locationId: string): Promise<void> {
  await q.query(`select app.raise_due_alerts($1)`, [locationId]);
  await syncMarginAlerts(q, locationId);
}

export function listAlerts(q: Queryable, locationId: string): Promise<AlertRow[]> {
  return rows<AlertRow>(
    q,
    `select a.id, a.type::text as type, a.payload,
            to_char(a.created_at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "createdAt", (a.resolved_at is not null) as resolved
     from alert a join location l on l.id = a.location_id where a.location_id = $1 and (a.resolved_at is null or a.resolved_at > now() - interval '7 days')
     order by (a.resolved_at is not null), a.created_at desc limit 100`,
    [locationId],
  );
}

export async function resolveAlert(q: Queryable, locationId: string, alertId: string): Promise<boolean> {
  if (!isUuid(alertId)) return false;
  const res = await rows(q, `update alert set resolved_at = now() where location_id = $1 and id = $2 and resolved_at is null returning id`, [locationId, alertId]);
  return res.length > 0;
}
