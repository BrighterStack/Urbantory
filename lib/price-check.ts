import { UserError, isUuid } from "./data";
import type { Queryable } from "./db";
import { emailConfigured, isEmail, sendEmail } from "./email";

// Price checks. Every so often (monthly unless changed) a supplier is asked to confirm the prices
// of what we buy from them. They open a link, and either press "No changes" or type the prices
// that moved. Their answer is never trusted blindly: a buyer sees it and applies it.

const rows = async <T>(q: Queryable, sql: string, params: unknown[] = []) => (await q.query(sql, params)).rows as T[];

/** The choices offered for how often to ask. 0 = never. */
export const PRICE_CHECK_CHOICES: { days: number; label: string }[] = [
  { days: 7, label: "Every week" },
  { days: 14, label: "Every 2 weeks" },
  { days: 30, label: "Every month" },
  { days: 60, label: "Every 2 months" },
  { days: 90, label: "Every 3 months" },
  { days: 0, label: "Never" },
];
export const rhythmLabel = (days: number) => PRICE_CHECK_CHOICES.find((c) => c.days === days)?.label ?? `Every ${days} days`;
const validDays = (n: number | null) => n != null && Number.isInteger(n) && n >= 0 && n <= 365;

/** A supplier's own rhythm wins; otherwise the location's. */
export function effectiveDays(supplierDays: number | null, locationDays: number): number {
  return supplierDays ?? locationDays;
}

export async function setPriceCheckDefault(q: Queryable, locationId: string, days: number): Promise<void> {
  if (!validDays(days)) throw new UserError("Choose how often to ask.");
  const res = await rows(q, `update location set price_check_days = $2 where id = $1 returning id`, [locationId, days]);
  if (res.length === 0) throw new UserError("Only an admin of this site can change this.");
}

/** days = null goes back to the location's rhythm. */
export async function setSupplierPriceCheckDays(q: Queryable, locationId: string, supplierId: string, days: number | null): Promise<void> {
  if (days != null && !validDays(days)) throw new UserError("Choose how often to ask.");
  if (!isUuid(supplierId)) throw new UserError("Supplier not found.");
  const res = await rows(q, `update supplier set price_check_days = $3 where location_id = $1 and id = $2 returning id`, [locationId, supplierId, days]);
  if (res.length === 0) throw new UserError("Supplier not found.");
}

export type PriceCheckLine = {
  id: string;
  supplierItemId: string;
  description: string;
  code: string | null;
  pack: string | null;
  per: "pack" | "lb";
  currentPrice: number | null;
  newPrice: number | null;
};

export type PriceCheckStatus = {
  locationDays: number;
  supplierDays: number | null;
  days: number;
  pricedProducts: number;
  /** True when it is time to ask again (or they have never been asked). */
  due: boolean;
  last: {
    id: string;
    token: string;
    createdAt: string;
    sentVia: "email" | "own_app" | null;
    opened: boolean;
    answeredAt: string | null;
    noChange: boolean | null;
    note: string | null;
    closed: boolean;
    applied: boolean | null;
    lines: PriceCheckLine[];
  } | null;
};

const LINE_SQL = `select pl.id, pl.supplier_item_id as "supplierItemId", si.description, si.supplier_code as code, si.pack_description as pack,
         case when si.priced_by = 'weight' then 'lb' else 'pack' end as per,
         pl.current_price::float8 as "currentPrice", pl.new_price::float8 as "newPrice"
  from price_check_line pl join supplier_item si on si.id = pl.supplier_item_id
  where pl.price_check_id = $1 order by si.description`;

export async function getPriceCheckStatus(q: Queryable, locationId: string, supplierId: string): Promise<PriceCheckStatus | null> {
  if (!isUuid(supplierId)) return null;
  const head = (
    await rows<{ locationDays: number; supplierDays: number | null; pricedProducts: number }>(
      q,
      `select l.price_check_days::int as "locationDays", s.price_check_days::int as "supplierDays",
              (select count(*)::int from supplier_item si where si.supplier_id = s.id and si.active and si.last_price is not null) as "pricedProducts"
       from supplier s join location l on l.id = s.location_id where s.location_id = $1 and s.id = $2`,
      [locationId, supplierId],
    )
  )[0];
  if (!head) return null;
  const last = (
    await rows<NonNullable<PriceCheckStatus["last"]> & { ageDays: number }>(
      q,
      `select c.id, c.token, to_char(c.created_at at time zone l.timezone, 'Mon FMDD') as "createdAt", c.sent_via as "sentVia",
              (c.opened_at is not null) as opened, to_char(c.answered_at at time zone l.timezone, 'Mon FMDD') as "answeredAt",
              c.no_change as "noChange", c.note, (c.closed_at is not null) as closed, c.applied,
              extract(epoch from now() - c.created_at) / 86400 as "ageDays"
       from price_check c join location l on l.id = c.location_id
       where c.location_id = $1 and c.supplier_id = $2 order by c.created_at desc limit 1`,
      [locationId, supplierId],
    )
  )[0];
  const days = effectiveDays(head.supplierDays, head.locationDays);
  const due = days > 0 && head.pricedProducts > 0 && (!last || Number(last.ageDays) >= days);
  return {
    ...head,
    days,
    due,
    last: last ? { ...last, lines: last.answeredAt && !last.closed ? await rows<PriceCheckLine>(q, LINE_SQL, [last.id]) : [] } : null,
  };
}

/** Starts a price check: a snapshot of every product we buy from this supplier that has a price. */
export async function createPriceCheck(q: Queryable, locationId: string, supplierId: string, userId: string | null): Promise<{ id: string; token: string; products: number }> {
  if (!isUuid(supplierId)) throw new UserError("Supplier not found.");
  const check = (
    await rows<{ id: string; token: string }>(
      q,
      `insert into price_check (location_id, supplier_id, created_by)
       select s.location_id, s.id, $3 from supplier s where s.location_id = $1 and s.id = $2 and s.active returning id, token`,
      [locationId, supplierId, userId],
    )
  )[0];
  if (!check) throw new UserError("Supplier not found.");
  const lines = await rows(
    q,
    `insert into price_check_line (location_id, price_check_id, supplier_item_id, current_price)
     select si.location_id, $3, si.id, si.last_price from supplier_item si join item i on i.id = si.item_id
     where si.location_id = $1 and si.supplier_id = $2 and si.active and i.active and si.last_price is not null returning id`,
    [locationId, supplierId, check.id],
  );
  if (lines.length === 0) throw new UserError("This supplier has no products with a price yet, so there is nothing to ask about.");
  return { ...check, products: lines.length };
}

export async function markPriceCheckSent(q: Queryable, locationId: string, checkId: string, via: "email" | "own_app"): Promise<void> {
  await q.query(`update price_check set sent_via = $3, sent_at = now() where location_id = $1 and id = $2`, [locationId, checkId, via]);
}

/** The message a supplier gets. Short, with the one-tap answer first. */
export function priceCheckText(siteName: string, products: number, link: string): string {
  return [
    `Hello from ${siteName},`,
    "",
    `Please confirm your current prices for the ${products} product${products === 1 ? "" : "s"} we buy from you.`,
    "",
    `If nothing has changed, open this link and press "No changes". It takes one tap:`,
    link,
    "",
    "If some prices have changed, type the new price next to those products on the same page.",
    "",
    "Thank you.",
  ].join("\n");
}
export const priceCheckLink = (origin: string, token: string) => `${origin}/p/${token}`;

// ---- the supplier's side: the token in the link is the only key --------------------------------

/** How long a link stays answerable. */
const LINK_DAYS = 60;

export type SupplierPriceCheck = { siteName: string; supplierName: string; answered: boolean; noChange: boolean | null; lines: PriceCheckLine[] };

export async function openPriceCheck(q: Queryable, token: string): Promise<SupplierPriceCheck | null> {
  if (!isUuid(token)) return null;
  const head = (
    await rows<{ id: string; siteName: string; supplierName: string; answered: boolean; noChange: boolean | null }>(
      q,
      `update price_check c set opened_at = coalesce(c.opened_at, now())
       from location l, supplier s
       where c.token = $1 and l.id = c.location_id and s.id = c.supplier_id and c.created_at > now() - make_interval(days => $2)
       returning c.id, l.name as "siteName", s.name as "supplierName", (c.answered_at is not null) as answered, c.no_change as "noChange"`,
      [token, LINK_DAYS],
    )
  )[0];
  if (!head) return null;
  const { id, ...view } = head;
  return { ...view, lines: await rows<PriceCheckLine>(q, LINE_SQL, [id]) };
}

/**
 * The supplier's answer. Taken once. "No changes" records just that; otherwise the prices they
 * typed are kept beside the old ones for a buyer to look at. Nothing in the catalog changes here.
 */
export async function answerPriceCheck(q: Queryable, token: string, answer: { noChange: boolean; prices: Record<string, number>; note?: string }): Promise<boolean> {
  if (!isUuid(token)) return false;
  const open = (
    await rows<{ id: string }>(q, `select id from price_check where token = $1 and answered_at is null and created_at > now() - make_interval(days => $2) for update`, [token, LINK_DAYS])
  )[0];
  if (!open) return false;
  let changed = 0;
  if (!answer.noChange) {
    for (const [lineId, price] of Object.entries(answer.prices)) {
      if (!isUuid(lineId) || !Number.isFinite(price) || !(price > 0) || price >= 100000) continue;
      const res = await rows(
        q,
        `update price_check_line set new_price = round($3::numeric, 4)
         where id = $1 and price_check_id = $2 and current_price is distinct from round($3::numeric, 4) returning id`,
        [lineId, open.id, price],
      );
      changed += res.length;
    }
  }
  await q.query(`update price_check set answered_at = now(), no_change = $2, note = $3 where id = $1`, [open.id, changed === 0, (answer.note ?? "").trim().slice(0, 500) || null]);
  return true;
}

// ---- the buyer's side --------------------------------------------------------------------------

/** Puts the supplier's new prices into the catalog (and the price history), or sets the answer aside. */
export async function closePriceCheck(q: Queryable, locationId: string, checkId: string, userId: string, apply: boolean): Promise<number> {
  if (!isUuid(checkId)) throw new UserError("Price check not found.");
  const check = (
    await rows<{ id: string }>(q, `select id from price_check where location_id = $1 and id = $2 and answered_at is not null and closed_at is null for update`, [locationId, checkId])
  )[0];
  if (!check) throw new UserError("This price check has already been dealt with.");
  let changed = 0;
  if (apply) {
    const lines = await rows<{ supplierItemId: string; newPrice: number }>(
      q,
      `select supplier_item_id as "supplierItemId", new_price::float8 as "newPrice" from price_check_line where price_check_id = $1 and new_price is not null`,
      [checkId],
    );
    for (const l of lines) {
      const res = await rows(q, `update supplier_item set last_price = $3 where location_id = $1 and id = $2 and last_price is distinct from $3 returning id`, [locationId, l.supplierItemId, l.newPrice]);
      if (res.length === 0) continue;
      await q.query(`insert into price_history (location_id, supplier_item_id, price, effective_date, source) values ($1, $2, $3, current_date, 'manual')`, [locationId, l.supplierItemId, l.newPrice]);
      changed += 1;
    }
  }
  await q.query(`update price_check set closed_at = now(), closed_by = $3, applied = $4 where location_id = $1 and id = $2`, [locationId, checkId, userId, apply]);
  return changed;
}

// ---- the clock ---------------------------------------------------------------------------------

/**
 * Emails every supplier whose price check is due. Only real locations, only suppliers with an
 * email address, and only when the app can send email itself. A few at a time, so a first run
 * does not send a flood. `send` stands in for the mail service in tests.
 */
export async function sendDuePriceChecks(q: Queryable, origin: string, send: typeof sendEmail = sendEmail, limit = 25): Promise<number> {
  const due = await rows<{ locationId: string; siteName: string; supplierId: string; email: string }>(
    q,
    `select s.location_id as "locationId", l.name as "siteName", s.id as "supplierId", s.email
     from supplier s join location l on l.id = s.location_id
     where l.active and not l.is_demo and s.active and s.email is not null
       and coalesce(s.price_check_days, l.price_check_days) > 0
       and exists (select 1 from supplier_item si join item i on i.id = si.item_id where si.supplier_id = s.id and si.active and i.active and si.last_price is not null)
       and not exists (select 1 from price_check c where c.supplier_id = s.id
                       and c.created_at > now() - make_interval(days => coalesce(s.price_check_days, l.price_check_days)::int))
     order by l.name, s.name limit $1`,
    [limit],
  );
  let sent = 0;
  for (const d of due) {
    if (!isEmail(d.email)) continue;
    const check = await createPriceCheck(q, d.locationId, d.supplierId, null);
    try {
      await send({
        to: d.email,
        subject: `Price check from ${d.siteName}`,
        text: priceCheckText(d.siteName, check.products, priceCheckLink(origin, check.token)),
        fromName: d.siteName,
        idempotencyKey: `price-check-${check.id}`,
      });
      await markPriceCheckSent(q, d.locationId, check.id, "email");
      sent += 1;
    } catch {
      // Left unsent: it shows on the supplier's page, where it can be sent by hand. Not retried until the next rhythm.
    }
  }
  return sent;
}

export { emailConfigured };
