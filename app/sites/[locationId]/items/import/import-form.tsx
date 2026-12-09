"use client";

import { useActionState } from "react";
import { importCatalogAction, type ImportState } from "./actions";

// Styles are repeated here because this part runs on the phone and must not pull in server code.
const inputClass =
  "w-full rounded-lg border border-black/20 bg-transparent px-3 py-3 text-base outline-none focus:border-black/60 dark:border-white/20 dark:focus:border-white/60";
const cardClass = "rounded-lg border border-black/10 p-4 dark:border-white/15";
const buttonClass =
  "inline-flex items-center justify-center rounded-lg bg-foreground px-4 py-3 text-base font-semibold text-background disabled:opacity-60";
const secondaryButtonClass = "inline-flex items-center justify-center rounded-lg border border-black/20 px-3 py-3 text-base dark:border-white/20";

export function ImportForm({ locationId, template }: { locationId: string; template: string }) {
  const [state, action, busy] = useActionState<ImportState, FormData>(importCatalogAction, null);
  const c = state?.checked;
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="locationId" value={locationId} />
      <label className="flex flex-col gap-1 text-sm font-medium">
        Spreadsheet file (saved as CSV)
        <input name="file" type="file" accept=".csv,.tsv,.txt,text/csv" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Or paste the rows here
        <textarea name="pasted" rows={5} placeholder={template} className={`${inputClass} font-mono text-xs`} />
      </label>
      <div className="flex gap-2">
        <button type="submit" name="mode" value="check" disabled={busy} className={`${secondaryButtonClass} flex-1`}>
          Check it first
        </button>
        <button type="submit" name="mode" value="import" disabled={busy} className={`${buttonClass} flex-1`}>
          {busy ? "Working…" : "Import"}
        </button>
      </div>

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
