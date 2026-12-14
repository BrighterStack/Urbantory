import { KeepTyped } from "@/components/keep-typed";
import { ListSearch } from "@/components/list-search";
import { Field, buttonClass, cardClass, inputClass, qty, smallInputClass } from "@/components/ui";
import { PhotoInput } from "@/components/photo-input";
import type { ReceiveSheetLine } from "@/lib/data";
import { submitReceiptAction } from "./actions";

const PROBLEM_LABEL: Record<string, string> = {
  short: "Short",
  damaged: "Damaged",
  wrong_item: "Wrong item",
  substitution: "Substitution",
  refused: "Refused (sent back)",
};


/** One product on the sheet. An ordered line must be filled in; anything else is optional. */
function Line({ l }: { l: ReceiveSheetLine }) {
  const key = l.orderLineId ?? l.supplierItemId;
  return (
        <li key={key} className={`${cardClass} flex flex-col gap-2`}>
          <input type="hidden" name={`si|${key}`} value={l.supplierItemId} />
          {l.orderLineId ? <input type="hidden" name={`ol|${key}`} value={l.orderLineId} /> : null}
          <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{l.itemName}</span>
              <span className="text-sm opacity-70">
                {l.description}
                {l.packDescription ? ` · ${l.packDescription}` : ""}
                {l.qtyOrdered != null ? ` · ordered ${qty(l.qtyOrdered)}` : ""}
              </span>
            </span>
            <label className="w-20 shrink-0 text-xs font-medium">
              Packs
              <input
                name={`recv|${key}`}
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                defaultValue={l.qtyOrdered ?? ""}
                required={l.orderLineId != null}
                className={`${smallInputClass} text-lg`}
              />
            </label>
          </div>
          <div className="flex gap-2">
            {l.isCatchWeight ? (
              <label className="flex-1 text-xs font-medium">
                Actual weight (lb)
                <input name={`wt|${key}`} type="number" inputMode="decimal" min="0" step="any" className={smallInputClass} />
              </label>
            ) : null}
            {l.requiresTemperature ? (
              <label className="flex-1 text-xs font-medium">
                Temperature (°F, cold food 41 or below)
                <input name={`temp|${key}`} type="number" inputMode="decimal" step="any" className={smallInputClass} />
              </label>
            ) : null}
            <label className="flex-1 text-xs font-medium">
              Problem
              <select name={`prob|${key}`} defaultValue="" className={smallInputClass}>
                <option value="">None</option>
                {Object.entries(PROBLEM_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="text-xs font-medium">
            Note (if there is a problem)
            <input name={`note|${key}`} maxLength={200} className={smallInputClass} />
          </label>
          <PhotoInput name={`photo|${key}`} label="Photo of the problem" />
        </li>
  );
}

/** The door-receiving sheet. With an order, amounts start as ordered; tap to change. */
export function ReceiveForm({
  locationId,
  supplierId,
  orderId,
  lines,
  extras = [],
  defaultReceiver,
  clientId,
}: {
  locationId: string;
  supplierId: string;
  orderId: string | null;
  lines: ReceiveSheetLine[];
  /** With an order: the supplier's other products, for anything delivered that was not ordered. */
  extras?: ReceiveSheetLine[];
  defaultReceiver: string;
  /** A one-time id for this sheet, so a double tap on Submit saves one delivery. */
  clientId: string;
}) {
  return (
    <form action={submitReceiptAction} className="flex flex-col gap-3">
        <KeepTyped id="receive" />
      <input type="hidden" name="locationId" value={locationId} />
      <input type="hidden" name="supplierId" value={supplierId} />
      <input type="hidden" name="clientId" value={clientId} />
      {orderId ? <input type="hidden" name="orderId" value={orderId} /> : null}
      <p className="text-sm opacity-70">
        {orderId
          ? "Amounts are filled in as ordered. Change any that are different, and enter 0 for anything that did not come. Amounts are in packs."
          : "Enter the packs delivered for each product. Leave the rest blank."}
      </p>
      <ListSearch listId="receive-lines" count={lines.length} placeholder="Search products" />
      <ul id="receive-lines" className="rows">
        {lines.map((l) => (
          <Line key={l.orderLineId ?? l.supplierItemId} l={l} />
        ))}
      </ul>
      {extras.length > 0 ? (
        <details className={cardClass}>
          <summary className="cursor-pointer font-medium">Something came that was not ordered?</summary>
          <div className="mt-3 flex flex-col gap-3">
            <p className="text-sm opacity-70">Enter the packs for anything else on this delivery. Leave the rest blank.</p>
            <ListSearch listId="receive-extras" count={extras.length} placeholder="Search this supplier's other products" />
            <ul id="receive-extras" className="rows">
              {extras.map((l) => (
                <Line key={l.supplierItemId} l={l} />
              ))}
            </ul>
          </div>
        </details>
      ) : null}
      <div className={cardClass}>
        <PhotoInput name="paperwork" label="Photo of the driver's paperwork" />
      </div>
      <Field label="Received by">
        <input name="receiverName" required maxLength={80} defaultValue={defaultReceiver} className={inputClass} />
      </Field>
      <button type="submit" className={`${buttonClass} sticky bottom-20 lg:bottom-4`}>
        Submit delivery
      </button>
    </form>
  );
}
