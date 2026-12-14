"use client";

import { useState } from "react";

export type VendorOption = {
  supplierItemId: string;
  supplierName: string;
  /** Pack as the supplier sells it, e.g. "25 lb case". */
  pack: string;
  packCost: number | null;
  /** Price per count unit, for comparing suppliers that sell different pack sizes. */
  perUnit: number | null;
  arrives: string;
  /** Packs needed if the item is ordered from this supplier. */
  packs: number;
  usual: boolean;
  cheapest: boolean;
};

const money = (n: number | null) => (n == null ? "no price" : `$${n.toFixed(2)}`);

/**
 * The right-hand cells of one row of the order sheet: which supplier to buy the item from, what
 * that supplier's pack is and costs, when it arrives, how many packs, and what the line comes to.
 * The amount follows the chosen supplier's pack size until the person types their own.
 */
export function OrderItemPick({
  options,
  unit,
  included = true,
  offSuppliers,
}: {
  options: VendorOption[];
  unit: string;
  /** False when the person unticked this item: it stays on the sheet but is left off the orders. */
  included?: boolean;
  /** Suppliers the person is not ordering from right now. */
  offSuppliers?: ReadonlySet<string>;
}) {
  const first = options.find((o) => o.usual) ?? options[0];
  const [chosen, setChosen] = useState(first.supplierItemId);
  const [packs, setPacks] = useState(first.packs ? String(first.packs) : "");
  const [typed, setTyped] = useState(false);
  const option = options.find((o) => o.supplierItemId === chosen) ?? first;
  const n = Number(packs);
  const supplierOff = offSuppliers?.has(option.supplierName) ?? false;
  const off = !included || supplierOff;
  const total = !off && option.packCost != null && Number.isFinite(n) && n > 0 ? n * option.packCost : null;

  return (
    <>
      <td>
        {options.length === 1 ? (
          <span className="block px-1.5 py-1">{option.supplierName}</span>
        ) : (
          <select
            aria-label="Order from"
            value={chosen}
            onChange={(e) => {
              const next = options.find((o) => o.supplierItemId === e.target.value) ?? first;
              setChosen(next.supplierItemId);
              if (!typed) setPacks(next.packs ? String(next.packs) : "");
            }}
            className="w-full min-w-40 rounded-md border border-line bg-surface px-1.5 py-1.5 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          >
            {options.map((o) => (
              <option key={o.supplierItemId} value={o.supplierItemId}>
                {o.supplierName} · {money(o.perUnit)}/{unit}
                {o.cheapest ? " · cheapest" : ""}
                {o.usual ? " · usual" : ""}
              </option>
            ))}
          </select>
        )}
        {supplierOff ? <span className="block px-1.5 text-xs text-amber-700 dark:text-amber-400">Not ordering from them now</span> : null}
      </td>
      <td className="whitespace-nowrap px-2 text-muted">{option.pack || "—"}</td>
      <td className="whitespace-nowrap px-2 text-right tabular-nums">{money(option.packCost)}</td>
      <td className="whitespace-nowrap px-2 text-muted">{option.arrives}</td>
      <td>
        <input
          aria-label="Packs"
          name={`qty|${chosen}`}
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={packs}
          disabled={off}
          onChange={(e) => {
            setTyped(true);
            setPacks(e.target.value);
          }}
          className="w-20 rounded-md border border-line bg-surface px-2 py-1.5 text-right text-base font-semibold tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-40"
        />
      </td>
      <td className="whitespace-nowrap px-2 text-right font-semibold tabular-nums">{total != null ? money(total) : "—"}</td>
    </>
  );
}
