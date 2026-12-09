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
 * For one item on the order sheet: choose which supplier to buy it from, then how many packs.
 * The amount follows the chosen supplier's pack size until the person types their own.
 */
export function OrderItemPick({ options, unit }: { options: VendorOption[]; unit: string }) {
  const first = options.find((o) => o.usual) ?? options[0];
  const [chosen, setChosen] = useState(first.supplierItemId);
  const [packs, setPacks] = useState(first.packs ? String(first.packs) : "");
  const [typed, setTyped] = useState(false);
  const option = options.find((o) => o.supplierItemId === chosen) ?? first;
  const field = "w-full rounded-lg border border-line bg-surface px-2 py-2 text-base outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20";

  return (
    <div className="flex items-end gap-2">
      <label className="min-w-0 flex-1 text-xs font-medium">
        Order from
        {options.length === 1 ? (
          <span className="block truncate py-2 text-base font-normal">{option.supplierName}</span>
        ) : (
          <select
            value={chosen}
            onChange={(e) => {
              const next = options.find((o) => o.supplierItemId === e.target.value) ?? first;
              setChosen(next.supplierItemId);
              if (!typed) setPacks(next.packs ? String(next.packs) : "");
            }}
            className={field}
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
        <span className="block text-xs font-normal opacity-70">
          {option.pack ? `${option.pack} · ` : ""}
          {money(option.packCost)} a pack · arrives {option.arrives}
        </span>
      </label>
      <label className="w-20 shrink-0 text-xs font-medium">
        Packs
        <input
          name={`qty|${chosen}`}
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={packs}
          onChange={(e) => {
            setTyped(true);
            setPacks(e.target.value);
          }}
          className={`${field} text-lg`}
        />
      </label>
    </div>
  );
}
