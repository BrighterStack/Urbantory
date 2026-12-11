"use client";

import { useMemo, useState } from "react";

export type EditLine = { id: string; itemName: string; product: string; packPrice: number | null; qty: number };
export type EditProduct = { id: string; itemName: string; product: string; packPrice: number | null };

const money = (n: number | null) => (n == null ? "no price" : `$${n.toFixed(2)}`);
const box = "w-20 rounded-md border border-line bg-surface px-2 py-1.5 text-right text-base font-semibold tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/20";

/**
 * An order that can still be changed, as one table: type a new amount on any line, take a line
 * off, or search the supplier's other products and add them. Sits inside the order's form; the
 * boxes are named "line|<line id>" and "add|<product id>", in packs.
 */
export function OrderEdit({ lines, products }: { lines: EditLine[]; products: EditProduct[] }) {
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(l.qty)])));
  const [added, setAdded] = useState<{ id: string; qty: string }[]>([]);
  const [search, setSearch] = useState("");

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const taken = new Set(added.map((a) => a.id));
  const found = words.length ? products.filter((p) => !taken.has(p.id) && words.every((w) => `${p.itemName} ${p.product}`.toLowerCase().includes(w))).slice(0, 12) : [];
  const amount = (packs: string, price: number | null) => {
    const n = Number(packs);
    return price != null && Number.isFinite(n) && n > 0 ? n * price : 0;
  };
  const total = lines.reduce((sum, l) => sum + amount(qty[l.id] ?? "", l.packPrice), 0) + added.reduce((sum, a) => sum + amount(a.qty, byId.get(a.id)?.packPrice ?? null), 0);

  return (
    <div className="flex flex-col gap-3">
      <div className="sheet-wrap">
        <table className="sheet min-w-[36rem]">
          <thead>
            <tr>
              <th>Item</th>
              <th>Product</th>
              <th className="text-right!">Pack price</th>
              <th>Packs</th>
              <th className="text-right!">Total</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const off = Number(qty[l.id]) === 0 && qty[l.id] !== "";
              return (
                <tr key={l.id} className={off ? "opacity-50" : ""}>
                  <td className={`px-2! font-medium ${off ? "line-through" : ""}`}>{l.itemName}</td>
                  <td className="px-2! text-muted">{l.product}</td>
                  <td className="whitespace-nowrap px-2! text-right tabular-nums">{money(l.packPrice)}</td>
                  <td>
                    <input aria-label={`Packs of ${l.itemName}`} name={`line|${l.id}`} type="number" inputMode="decimal" min="0" step="any" required value={qty[l.id] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [l.id]: e.target.value }))} className={box} />
                  </td>
                  <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">{money(amount(qty[l.id] ?? "", l.packPrice))}</td>
                  <td className="px-2! text-right">
                    <button type="button" onClick={() => setQty((q) => ({ ...q, [l.id]: off ? String(l.qty || 1) : "0" }))} className="rounded-md border border-line px-2 py-1 text-xs font-medium hover:border-brand">
                      {off ? "Put back" : "Remove"}
                    </button>
                  </td>
                </tr>
              );
            })}
            {added.map((a) => {
              const p = byId.get(a.id)!;
              return (
                <tr key={a.id} className="bg-brand/5">
                  <td className="px-2! font-medium">
                    {p.itemName} <span className="text-xs font-normal text-muted">· new</span>
                  </td>
                  <td className="px-2! text-muted">{p.product}</td>
                  <td className="whitespace-nowrap px-2! text-right tabular-nums">{money(p.packPrice)}</td>
                  <td>
                    <input aria-label={`Packs of ${p.itemName}`} name={`add|${a.id}`} type="number" inputMode="decimal" min="0" step="any" value={a.qty} onChange={(e) => setAdded((list) => list.map((x) => (x.id === a.id ? { ...x, qty: e.target.value } : x)))} className={box} />
                  </td>
                  <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">{money(amount(a.qty, p.packPrice))}</td>
                  <td className="px-2! text-right">
                    <button type="button" onClick={() => setAdded((list) => list.filter((x) => x.id !== a.id))} className="rounded-md border border-line px-2 py-1 text-xs font-medium hover:border-brand">
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
            <tr>
              <td colSpan={4} className="px-2! py-2! font-semibold">
                Estimated total
              </td>
              <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">{money(total)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>

      {products.length > 0 ? (
        <div className="flex flex-col gap-2">
          <label className="text-xs font-medium">
            Add an item from this supplier ({products.length} more)
            <input
              type="search"
              inputMode="search"
              value={search}
              placeholder="Search this supplier's products"
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault(); // do not send the form
              }}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-base font-normal outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
          </label>
          {words.length && found.length === 0 ? <span className="text-xs opacity-70">Nothing matches.</span> : null}
          {found.length > 0 ? (
            <div className="sheet-wrap">
              <table className="sheet">
                <tbody>
                  {found.map((p) => (
                    <tr key={p.id}>
                      <td className="px-2! font-medium">{p.itemName}</td>
                      <td className="px-2! text-muted">{p.product}</td>
                      <td className="whitespace-nowrap px-2! text-right tabular-nums">{money(p.packPrice)}</td>
                      <td className="px-2! text-right">
                        <button type="button" onClick={() => setAdded((list) => [...list, { id: p.id, qty: "1" }])} className="rounded-md border border-line px-3 py-1 text-sm font-medium hover:border-brand">
                          Add
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
