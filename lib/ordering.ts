// The sums behind the order screen: when a supplier's next deliveries land, how long stock will
// last, and how much to order so it lasts until the delivery after next. No database here, so
// the rules can be tested on their own.

export type Clock = { /** 0 = Sunday ... 6 = Saturday */ dow: number; /** HH:MM */ time: string; /** YYYY-MM-DD */ date: string };

export type Schedule = {
  /** Days from today until the next day an order can go in (0 = today). */
  orderInDays: number;
  /** Days from today until that order arrives. */
  deliveryInDays: number;
  /** Days from today until the delivery after that one arrives: what this order has to last until. */
  coverDays: number;
  orderDate: string;
  deliveryDate: string;
  nextDeliveryDate: string;
};

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "Thu Dec 10" */
export function dayLabel(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * When the next order can go in and when it and the following one arrive. A supplier with no
 * order days set is treated as taking orders every day. Past today's cutoff, today does not count.
 */
export function deliverySchedule(supplier: { orderDays: number[]; cutoffTime: string | null; leadDays: number }, now: Clock): Schedule {
  const days = supplier.orderDays.length ? supplier.orderDays : [0, 1, 2, 3, 4, 5, 6];
  const lead = Math.max(0, Math.trunc(supplier.leadDays));
  const pastCutoff = supplier.cutoffTime != null && now.time > supplier.cutoffTime;
  const isOrderDay = (offset: number) => days.includes((now.dow + offset) % 7);
  let first = pastCutoff ? 1 : 0;
  while (!isOrderDay(first)) first += 1;
  let second = first + 1;
  while (!isOrderDay(second)) second += 1;
  return {
    orderInDays: first,
    deliveryInDays: first + lead,
    coverDays: second + lead,
    orderDate: addDays(now.date, first),
    deliveryDate: addDays(now.date, first + lead),
    nextDeliveryDate: addDays(now.date, second + lead),
  };
}

export type Need = {
  /** Whole packs to order. */
  packs: number;
  /** What the amount is based on: what gets used per day, or the par level, or nothing to go on. */
  basis: "usage" | "par" | "none";
  /** True when the item has a daily use but filling back to par asked for more (a slow mover), so par set the amount. */
  toPar: boolean;
  /** True when the item has never been counted, so there is no stock figure to work from and nothing is suggested. */
  uncounted: boolean;
  /** Days the stock on hand will last at the usual rate. Null when the rate is not known. */
  daysLeft: number | null;
  /** True when stock on hand runs out before this order would arrive. */
  runsShort: boolean;
};

/**
 * How many packs to order.
 * - With a known daily use: enough to last until the delivery after next, plus the item's minimum
 *   as a safety cushion, less what is on hand and already on order.
 * - Without one: fill back up to par.
 * - With both, whichever asks for more: par is the floor, so an item bought once a month is not
 *   ordered down to almost nothing.
 * - Never counted: nothing is suggested, because there is no stock figure to subtract.
 */
export function orderNeed(i: {
  onHand: number;
  onOrder: number;
  par: number | null;
  min: number | null;
  usagePerDay: number | null;
  unitsPerPack: number;
  coverDays: number;
  deliveryInDays: number;
  /** False when the item has never been counted. Defaults to counted. */
  counted?: boolean;
}): Need {
  const packsFor = (short: number) => (short > 0 && i.unitsPerPack > 0 ? Math.ceil(short / i.unitsPerPack - 1e-9) : 0);
  if (i.counted === false) return { packs: 0, basis: "none", toPar: false, uncounted: true, daysLeft: null, runsShort: false };
  const parPacks = i.par != null ? packsFor(i.par - i.onHand - i.onOrder) : 0;
  if (i.usagePerDay != null && i.usagePerDay > 0) {
    const daysLeft = Math.round((i.onHand / i.usagePerDay) * 10) / 10;
    const target = i.usagePerDay * i.coverDays + (i.min ?? 0);
    const usagePacks = packsFor(target - i.onHand - i.onOrder);
    return { packs: Math.max(usagePacks, parPacks), basis: "usage", toPar: parPacks > usagePacks, uncounted: false, daysLeft, runsShort: daysLeft < i.deliveryInDays };
  }
  if (i.par != null) return { packs: parPacks, basis: "par", toPar: false, uncounted: false, daysLeft: null, runsShort: false };
  return { packs: 0, basis: "none", toPar: false, uncounted: false, daysLeft: null, runsShort: false };
}

/** % change from the price before to the price now, to one decimal. Null when there is nothing to compare. */
export function priceChangePct(now: number | null, before: number | null): number | null {
  if (now == null || before == null || !(before > 0) || now === before) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}
