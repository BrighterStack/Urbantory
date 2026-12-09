import { describe, expect, it } from "vitest";
import { deliverySchedule, orderNeed, priceChangePct } from "./ordering";

// Wednesday 9 December 2026.
const wed = (time: string) => ({ dow: 3, time, date: "2026-12-09" });

describe("delivery schedule", () => {
  const monWedFri = { orderDays: [1, 3, 5], cutoffTime: "14:00", leadDays: 1 };

  it("before the cutoff on an order day: order today, arrives tomorrow, next one after that", () => {
    expect(deliverySchedule(monWedFri, wed("09:30"))).toMatchObject({
      orderInDays: 0,
      deliveryInDays: 1,
      coverDays: 3,
      deliveryDate: "2026-12-10",
      nextDeliveryDate: "2026-12-12",
    });
  });

  it("after the cutoff today no longer counts", () => {
    expect(deliverySchedule(monWedFri, wed("15:00"))).toMatchObject({ orderInDays: 2, deliveryInDays: 3, coverDays: 6, orderDate: "2026-12-11", nextDeliveryDate: "2026-12-15" });
  });

  it("no order days set means any day; no cutoff means today still counts", () => {
    expect(deliverySchedule({ orderDays: [], cutoffTime: null, leadDays: 2 }, wed("23:00"))).toMatchObject({ orderInDays: 0, deliveryInDays: 2, coverDays: 3 });
  });

  it("a once-a-week supplier has to cover a whole week", () => {
    expect(deliverySchedule({ orderDays: [3], cutoffTime: null, leadDays: 1 }, wed("10:00"))).toMatchObject({ deliveryInDays: 1, coverDays: 8 });
  });
});

describe("how much to order", () => {
  const base = { onHand: 30, onOrder: 0, par: 100, min: 10, unitsPerPack: 25, coverDays: 3, deliveryInDays: 1 };

  it("with a known daily use, orders enough to last until the delivery after next plus the minimum", () => {
    // 20 a day x 3 days + 10 cushion = 70; have 30; short 40 -> 2 packs of 25.
    expect(orderNeed({ ...base, usagePerDay: 20 })).toEqual({ packs: 2, basis: "usage", daysLeft: 1.5, runsShort: false });
  });

  it("flags stock that runs out before the order arrives", () => {
    expect(orderNeed({ ...base, usagePerDay: 20, deliveryInDays: 2 }).runsShort).toBe(true);
  });

  it("what is already on order is not ordered again", () => {
    expect(orderNeed({ ...base, usagePerDay: 20, onOrder: 50 }).packs).toBe(0);
  });

  it("without a daily use it fills back to par; with neither it suggests nothing", () => {
    expect(orderNeed({ ...base, usagePerDay: null })).toEqual({ packs: 3, basis: "par", daysLeft: null, runsShort: false });
    expect(orderNeed({ ...base, usagePerDay: 0, par: null }).basis).toBe("none");
  });
});

describe("price change", () => {
  it("is the % move from the price before", () => {
    expect(priceChangePct(31.5, 30)).toBe(5);
    expect(priceChangePct(27, 30)).toBe(-10);
    expect(priceChangePct(30, 30)).toBeNull();
    expect(priceChangePct(30, null)).toBeNull();
  });
});
