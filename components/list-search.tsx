"use client";

import { useState } from "react";

/**
 * A search box for a long list on the same page. It only hides rows that do not match; hidden
 * rows keep whatever was typed in them and are still sent with the form.
 */
export function ListSearch({ listId, count, placeholder = "Search this list" }: { listId: string; count: number; placeholder?: string }) {
  const [shown, setShown] = useState<number | null>(null);
  if (count < 8) return null;

  const filter = (value: string) => {
    const words = value.toLowerCase().split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const row of document.querySelectorAll<HTMLElement>(`#${listId} > li, #${listId} > tr`)) {
      const text = (row.textContent ?? "").toLowerCase();
      const match = words.every((w) => text.includes(w));
      row.hidden = !match;
      if (match) visible += 1;
    }
    setShown(words.length ? visible : null);
  };

  return (
    <div className="flex flex-col gap-1">
      <input
        type="search"
        inputMode="search"
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(e) => filter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault(); // do not send the form the list sits in
        }}
        className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-base outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
      />
      {shown != null ? (
        <span className="text-xs opacity-70" aria-live="polite">
          {shown === 0 ? "Nothing matches." : `Showing ${shown} of ${count}.`}
        </span>
      ) : null}
    </div>
  );
}
