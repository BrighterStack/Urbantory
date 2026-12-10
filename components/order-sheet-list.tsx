"use client";

import { useMemo, useState } from "react";
import { OrderItemPick, type VendorOption } from "./order-item-pick";

export type SheetItem = {
  itemId: string;
  itemName: string;
  /** The line under the name: on hand, par, usage. */
  status: string;
  need: string;
  runsShort: boolean;
  needed: boolean;
  unit: string;
  options: VendorOption[];
};

const SHOWN_AT_ONCE = 40;

/**
 * The order sheet for a big catalog. Items that need ordering are always shown; anything else is
 * found by searching and stays on the sheet once found, so a typed amount is never lost. Drawing
 * every item at once made the page take most of a minute with a real catalog.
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
        <ul className="rows">
          {sheet.map((i) => (
            <li key={i.itemId} className="card flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 shadow-sm">
              <span className="flex flex-col">
                <span className="font-medium">{i.itemName}</span>
                <span className={`text-sm ${i.runsShort ? "font-semibold text-red-600 dark:text-red-400" : "opacity-70"}`}>{i.status}</span>
                <span className="text-sm font-medium">{i.need}</span>
              </span>
              <OrderItemPick unit={i.unit} options={i.options} />
            </li>
          ))}
        </ul>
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
              <ul className="rows">
                {found.slice(0, SHOWN_AT_ONCE).map((id) => {
                  const i = byId.get(id)!;
                  return (
                    <li key={id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{i.itemName}</span>
                        <span className="block truncate text-xs opacity-70">
                          {i.status} · {i.options.map((o) => o.supplierName).join(", ")}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setAdded((a) => [...a, id])}
                        className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-sm font-medium hover:border-brand"
                      >
                        Add
                      </button>
                    </li>
                  );
                })}
                {found.length > SHOWN_AT_ONCE ? <li className="px-3 py-2 text-xs opacity-70">{found.length - SHOWN_AT_ONCE} more match. Type more to narrow it down.</li> : null}
              </ul>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
