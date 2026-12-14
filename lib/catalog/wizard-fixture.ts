import type { MarketManFiles } from "./wizard";

// Made-up data in the shape MarketMan gives. No real supplier, price or item is in here.
const ITEM_FIELDS = ["ItemID", "Name", "Category", "BOMPrice", "Min", "Par", "StockCount", "ItemMeasureTypeName", "LastCountDate"];
export const sample = (): MarketManFiles => ({
  items: {
    fields: ITEM_FIELDS,
    rows: [
      [1, "Burger Buns", "Breads", 0.5, null, 96, 40, "EA", "2026-01-05T23:59:59"],
      [2, "Cola Cans", "Drinks", 0.7, null, 48, 24, "EA", "2026-01-05T23:59:59"],
      [3, "Label Printer", "", 199, null, null, 0, "EA", null],
      [4, "Foil Roll", "Paper Goods", 20, 1, 6, 5, "EA", "2026-01-05T23:59:59"],
      [5, "Chuck", "Meat", 9.5, null, 200, 0, "lb", null],
      [6, "burger buns", "Breads", 0.5, null, 10, 0, "EA", null],
    ],
  },
  prices: {
    fields: ["ItemID", "CatalogItemID", "CatalogItemName", "BarcodeVendor", "VendorID", "VendorName", "Price", "PriceViewPerItem"],
    rows: [
      [1, 101, "Brioche bun 8 x 12", "BN-12", 9001, "Example Bakery", 48, 0.5],
      [2, 102, "Cola 24pk", "C24", 9002, "Example Drinks", 16.99, 0.7],
      [3, 103, "Label Printer", "", 9003, "Example Online Shop", 199, null],
      [4, 104, "Foil roll 18in", "F18", 9004, "Example Paper", 20, null],
      [5, 105, "Chuck boneless", "CH1", 9005, "Example Meats", null, null],
      [5, 106, "Chuck case", "CH2", 9006, "Unlisted Butcher", 22.8, null],
    ],
  },
  vendors: [
    { id: 9001, name: "Example Bakery", group: "Breads", orderEmails: "Orders@bakery.example", orderSms: "5550100", orderDays: [["0", "06:00 PM"], ["2", "05:00 PM"]], usedForOrders: true, minimum: 150 },
    { id: 9002, name: "Example Drinks", group: "Drinks", orderEmails: null, orderSms: "5550101", orderDays: [], usedForOrders: true },
    { id: 9003, name: "Example Online Shop", group: "Restaurant Supplies", orderEmails: null, orderSms: null, orderDays: [], usedForOrders: false },
    { id: 9004, name: "Example Paper", group: "Paper Goods", orderEmails: "", orderSms: "", phone: "5550102", orderDays: [], usedForOrders: true },
    { id: 9005, name: "Example Meats", group: "Meat", orderEmails: "a@meats.example; b@meats.example", orderDays: [["1", "09:30 PM"]], usedForOrders: true },
  ],
  storage: [
    { id: "71", name: "Walk-in", items: [1, 5] },
    { id: "72", name: "Dry store", items: [1, 4] },
  ],
});
