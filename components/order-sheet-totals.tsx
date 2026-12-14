"use client";

import { useEffect, useRef, useState } from "react";

export type SheetProduct = { supplierId: string; packCost: number | null };
export type SheetSupplier = { name: string; minimum: number | null };

const money = (n: number) => `$${n.toFixed(2)}`;

/**
 * A running total per supplier for the order sheet it sits in, so a below-minimum order is
 * seen before the orders are made, not after. It reads the sheet's own "qty|<product>" boxes.
 */
export function OrderSheetTotals({ products, suppliers }: { products: Record<string, SheetProduct>; suppliers: Record<string, SheetSupplier> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [totals, setTotals] = useState<Record<string, number>>({});

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const sum = () => {
      const next: Record<string, number> = {};
      for (const input of form.querySelectorAll<HTMLInputElement>('input[name^="qty|"]')) {
        const packs = Number(input.value);
        const product = products[input.name.slice(4)];
        // A box that is switched off (item or supplier unticked) is not sent, so it is not counted.
        if (input.disabled || !product || !Number.isFinite(packs) || packs <= 0) continue;
        next[product.supplierId] = (next[product.supplierId] ?? 0) + packs * (product.packCost ?? 0);
      }
      setTotals(next);
    };
    sum();
    // A change of supplier renames the box a moment after the event, so add up on the next tick.
    const later = () => setTimeout(sum, 0);
    form.addEventListener("input", later);
    form.addEventListener("change", later);
    return () => {
      form.removeEventListener("input", later);
      form.removeEventListener("change", later);
    };
  }, [products]);

  const rows = Object.entries(totals)
    .map(([id, total]) => ({ id, total, ...(suppliers[id] ?? { name: "Supplier", minimum: null }) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (rows.length === 0) return <div ref={ref} />;
  return (
    <div ref={ref} aria-live="polite" className="flex flex-col gap-1">
      <span className="text-xs font-semibold uppercase tracking-wider text-muted">Orders this will make</span>
      <ul className="rows">
        {rows.map((r) => {
          const below = r.minimum != null && r.total < r.minimum;
          return (
            <li key={r.id} className={`flex items-center justify-between gap-3 px-3 py-2 text-sm ${below ? "bg-amber-500/15" : ""}`}>
              <span className="min-w-0">
                <span className="font-medium">{r.name}</span>
                {below ? (
                  <span className="block text-xs">
                    Below their minimum of {money(r.minimum!)}. Add {money(r.minimum! - r.total)} more.
                  </span>
                ) : null}
              </span>
              <span className="font-semibold">{money(r.total)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
