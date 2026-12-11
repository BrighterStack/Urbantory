"use client";

import { useMemo, useState } from "react";
import { OrderItemPick, type VendorOption } from "./order-item-pick";

export type SheetItem = {
  itemId: string;
  itemName: string;
  /** Short facts for their own columns. */
  onHand: string;
  par: string;
  need: string;
  /** Anything else worth a line under the name: on order, usage, runs short. */
  note: string;
  runsShort: boolean;
  needed: boolean;
  unit: string;
  options: VendorOption[];
};

const SHOWN_AT_ONCE = 40;

/**
 * The order sheet, as one table: a row per item with where to buy it and how many packs. Items
 * that need ordering are always shown; anything else is found by searching and stays on the sheet
 * once added, so a typed amount is never lost. (Drawing a whole real catalog at once was too slow.)
 */
export function OrderSheetList({ items }: { items: SheetItem[] }) {
  const [search, setSearch] = useState("");
  const [added, setAdded] = useState<string[]>([]);

  const haystack = useMemo(
    () => items.map((i) => ({ id: i.itemId, text: `${i.itemName} ${i.options.map((o) => `${o.supplierName} ${o.pack}`).join(" ")}`.toLowerCase() })),
    [items],
  );
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const onSheet = new Set([...items.filter((i) => i.needed).map((i) => i.itemId), ...added]);
  const found = words.length ? haystack.filter((h) => !onSheet.has(h.id) && words.every((w) => h.text.includes(w))).map((h) => h.id) : [];
  const byId = useMemo(() => new Map(items.map((i) => [i.itemId, i])), [items]);
  const sheet = items.filter((i) => onSheet.has(i.itemId));
  const others = items.length - sheet.length;

  return (
    <div className="flex flex-col gap-3">
      {sheet.length > 0 ? (
        <div className="sheet-wrap">
          <table className="sheet min-w-[58rem]">
            <thead>
              <tr>
                <th>Item</th>
                <th className="text-right!">On hand</th>
                <th className="text-right!">Par</th>
                <th className="text-right!">Need</th>
                <th>Order from</th>
                <th>Pack</th>
                <th className="text-right!">Pack price</th>
                <th>Arrives</th>
                <th>Packs</th>
                <th className="text-right!">Total</th>
              </tr>
            </thead>
            <tbody>
              {sheet.map((i) => (
                <tr key={i.itemId}>
                  <td className="min-w-56 px-2! py-1.5!">
                    <span className="block font-medium">{i.itemName}</span>
                    {i.note ? <span className={`block text-xs ${i.runsShort ? "font-semibold text-red-600 dark:text-red-400" : "text-muted"}`}>{i.note}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-2! text-right tabular-nums">{i.onHand}</td>
                  <td className="whitespace-nowrap px-2! text-right tabular-nums text-muted">{i.par}</td>
                  <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">{i.need}</td>
                  <OrderItemPick unit={i.unit} options={i.options} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {others > 0 ? (
        <div className="flex flex-col gap-2">
          <label className="text-xs font-medium">
            Add another item ({others} more in the catalog)
            <input
              type="search"
              inputMode="search"
              value={search}
              placeholder="Search items or suppliers"
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault(); // do not send the order form
              }}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-base font-normal outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
          </label>
          {words.length ? (
            found.length === 0 ? (
              <span className="text-xs opacity-70">Nothing matches.</span>
            ) : (
              <div className="sheet-wrap">
                <table className="sheet">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="text-right!">On hand</th>
                      <th className="text-right!">Par</th>
                      <th>Suppliers</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {found.slice(0, SHOWN_AT_ONCE).map((id) => {
                      const i = byId.get(id)!;
                      return (
                        <tr key={id}>
                          <td className="px-2! font-medium">{i.itemName}</td>
                          <td className="whitespace-nowrap px-2! text-right tabular-nums">{i.onHand}</td>
                          <td className="whitespace-nowrap px-2! text-right tabular-nums text-muted">{i.par}</td>
                          <td className="px-2! text-muted">{i.options.map((o) => o.supplierName).join(", ")}</td>
                          <td className="px-2! text-right">
                            <button type="button" onClick={() => setAdded((a) => [...a, id])} className="rounded-md border border-line px-3 py-1 text-sm font-medium hover:border-brand">
                              Add
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {found.length > SHOWN_AT_ONCE ? <p className="px-3 py-2 text-xs opacity-70">{found.length - SHOWN_AT_ONCE} more match. Type more to narrow it down.</p> : null}
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
