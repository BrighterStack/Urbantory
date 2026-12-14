"use client";

import { useActionState } from "react";
import { preparePage } from "@/components/photo-input";
import { importCatalogAction, type ImportState } from "./actions";

// Styles are repeated here because this part runs on the phone and must not pull in server code.
const inputClass =
  "w-full rounded-xl border border-line bg-surface px-3 py-3 text-base outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20";
const cardClass = "rounded-2xl border border-line bg-surface p-4 shadow-sm";
const buttonClass =
  "inline-flex items-center justify-center rounded-xl bg-brand px-4 py-3 text-base font-semibold text-brand-ink shadow-sm disabled:opacity-60";
const secondaryButtonClass = "inline-flex items-center justify-center rounded-lg border border-black/20 px-3 py-3 text-base dark:border-white/20";

export function ImportForm({ locationId, template }: { locationId: string; template: string }) {
  const [state, action, busy] = useActionState<ImportState, FormData>(importCatalogAction, null);
  const c = state?.checked;
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="locationId" value={locationId} />
      <label className="flex flex-col gap-1 text-sm font-medium">
        Spreadsheet (saved as CSV), a PDF, or a photo of a price list (you can take one now)
        <input name="file" type="file" accept=".csv,.tsv,.txt,text/csv,application/pdf,image/*" onChange={(e) => void preparePage(e.currentTarget)} className={inputClass} />
        <span className="text-xs font-normal opacity-70">A photo or PDF is read for you, then shown below so you can check and correct it before importing.</span>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Or paste the rows here
        <textarea key={state?.readText ?? "empty"} name="pasted" rows={state?.readText ? 10 : 5} defaultValue={state?.readText ?? ""} placeholder={template} className={`${inputClass} font-mono text-xs`} />
      </label>
      <div className="flex gap-2">
        <button type="submit" name="mode" value="check" disabled={busy} className={`${secondaryButtonClass} flex-1`}>
          Check it first
        </button>
        <button type="submit" name="mode" value="import" disabled={busy} className={`${buttonClass} flex-1`}>
          {busy ? "Working…" : "Import"}
        </button>
      </div>

      {state?.readText ? (
        <p role="status" className="rounded-lg bg-amber-500/15 p-3 text-sm">
          Read from your photo or PDF. Nothing is saved yet: check the rows in the box above against the page, fix anything wrong, then tap Import.
        </p>
      ) : null}
      {state?.error ? (
        <p role="alert" className="rounded-lg bg-red-600/10 p-3 text-sm text-red-700 dark:text-red-300">
          {state.error}
        </p>
      ) : null}
      {state?.done ? (
        <p role="status" className="rounded-lg bg-green-600/10 p-3 text-sm text-green-800 dark:text-green-300">
          Imported. {state.done.itemsAdded} new items ({state.done.itemsKept} already there and left alone), {state.done.suppliersAdded} new suppliers,{" "}
          {state.done.productsAdded} supplier products added and {state.done.productsUpdated} updated.
          {state.done.skipped ? ` ${state.done.skipped} rows were left out. They are listed below.` : ""} New items are marked &quot;not reviewed&quot; until someone checks them.
          {state.done.unitsAdded?.length ? ` Count units added to this location: ${state.done.unitsAdded.join(", ")}.` : ""}
          {state.done.areasAdded ? ` ${state.done.areasAdded} storage area${state.done.areasAdded === 1 ? "" : "s"} added.` : ""}
          {state.done.openingCounts ? ` ${state.done.openingCounts} items given an opening count.` : ""}
          {state.done.notes?.length ? (
            <span className="mt-2 block">
              <b>To check:</b>
              {state.done.notes.slice(0, 50).map((n) => (
                <span key={n} className="block">
                  {n}
                </span>
              ))}
            </span>
          ) : null}
        </p>
      ) : null}
      {c ? (
        <div className={`${cardClass} flex flex-col gap-2 text-sm`}>
          {!state?.done ? (
            <p className="font-semibold">
              {c.ready} rows are ready. {c.problems.length ? `${c.problems.length} need fixing.` : "Nothing needs fixing."}
            </p>
          ) : null}
          {c.unknownColumns.length ? <p className="opacity-70">Columns not used: {c.unknownColumns.join(", ")}</p> : null}
          {c.problems.map((p, i) => (
            <p key={`p${i}`} className="text-red-700 dark:text-red-300">
              Line {p.line}: {p.message}
            </p>
          ))}
          {c.warnings.map((p, i) => (
            <p key={`w${i}`} className="text-amber-700 dark:text-amber-400">
              Line {p.line}: {p.message} (imported, but check it)
            </p>
          ))}
        </div>
      ) : null}
    </form>
  );
}
