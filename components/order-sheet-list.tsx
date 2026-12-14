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
  // Being below par does not mean it gets ordered today: untick an item, or a whole supplier.
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [offSuppliers, setOffSuppliers] = useState<ReadonlySet<string>>(new Set());
  const toggle = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };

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
  const supplierNames = [...new Set(sheet.flatMap((i) => i.options.map((o) => o.supplierName)))].sort((a, b) => a.localeCompare(b));
  const allTicked = sheet.every((i) => !skipped.has(i.itemId));

  return (
    <div className="flex flex-col gap-3">
      {sheet.length > 0 && supplierNames.length > 1 ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-xs font-semibold uppercase tracking-wider text-muted">Suppliers to order from now</legend>
          <div className="flex flex-wrap gap-1.5">
            {supplierNames.map((name) => (
              <label key={name} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${offSuppliers.has(name) ? "border-line opacity-60" : "border-brand font-medium"}`}>
                <input type="checkbox" checked={!offSuppliers.has(name)} onChange={() => setOffSuppliers((s) => toggle(s, name))} className="size-4" />
                {name}
              </label>
            ))}
          </div>
          <span className="text-xs opacity-70">Untick a supplier to leave them out this time. Untick an item in the list to leave just that one out. Nothing unticked is ordered.</span>
        </fieldset>
      ) : null}
      {sheet.length > 0 ? (
        <div className="sheet-wrap">
          <table className="sheet min-w-[60rem]">
            <thead>
              <tr>
                <th className="w-10">
                  <input
                    type="checkbox"
                    aria-label="Order every item"
                    checked={allTicked}
                    onChange={() => setSkipped(allTicked ? new Set(sheet.map((i) => i.itemId)) : new Set())}
                    className="size-4"
                  />
                </th>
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
                <tr key={i.itemId} className={skipped.has(i.itemId) ? "opacity-50" : ""}>
                  <td className="px-2! text-center">
                    <input type="checkbox" aria-label={`Order ${i.itemName}`} checked={!skipped.has(i.itemId)} onChange={() => setSkipped((s) => toggle(s, i.itemId))} className="size-4" />
                  </td>
                  <td className="min-w-56 px-2! py-1.5!">
                    <span className="block font-medium">{i.itemName}</span>
                    {i.note ? <span className={`block text-xs ${i.runsShort ? "font-semibold text-red-600 dark:text-red-400" : "text-muted"}`}>{i.note}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-2! text-right tabular-nums">{i.onHand}</td>
                  <td className="whitespace-nowrap px-2! text-right tabular-nums text-muted">{i.par}</td>
                  <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">{i.need}</td>
                  <OrderItemPick unit={i.unit} options={i.options} included={!skipped.has(i.itemId)} offSuppliers={offSuppliers} />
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
