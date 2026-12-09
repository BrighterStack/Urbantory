import { KeepTyped } from "@/components/keep-typed";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, sitePage } from "@/components/ui";
import { listItems } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { WASTE_REASONS, WASTE_REASON_LABEL, listWaste } from "@/lib/waste";
import { logWasteAction } from "./actions";

/** Two taps to say what was thrown away, so missing stock can be told apart from waste. */
export default sitePage(async function WastePage({ params, searchParams }: PageProps<"/sites/[locationId]/waste">) {
  const { locationId } = await params;
  const { site, data } = await loadSite(locationId, async (q, s) => ({
    items: (await listItems(q, locationId)).filter((i) => i.active),
    log: await listWaste(q, locationId, can(s, "buyer", "manager", "admin")),
  }));
  const showValue = can(site, "buyer", "manager", "admin");

  return (
    <SiteShell site={site} title="Waste" query={await searchParams}>
      <p className="text-sm opacity-70">
        Log anything thrown away or given out. It does not change stock (the next count does that); it shows where stock went.
      </p>
      <form action={logWasteAction} className={`${cardClass} flex flex-col gap-3`}>
        <KeepTyped id="waste" />
        <input type="hidden" name="locationId" value={site.locationId} />
        <Field label="Item">
          <select name="itemId" required defaultValue="" className={inputClass}>
            <option value="" disabled>
              Choose…
            </option>
            {data.items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
                {i.baseUnit ? ` (${i.baseUnit})` : ""}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex gap-2">
          <Field label="How much (in the unit shown)">
            <input name="qty" type="number" inputMode="decimal" min="0" step="any" required className={inputClass} />
          </Field>
          <Field label="Why">
            <select name="reason" required defaultValue="spoiled" className={inputClass}>
              {WASTE_REASONS.map((r) => (
                <option key={r} value={r}>
                  {WASTE_REASON_LABEL[r]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Note (optional)">
          <input name="note" maxLength={300} className={inputClass} />
        </Field>
        <button type="submit" className={buttonClass}>
          Log waste
        </button>
      </form>

      <h2 className="font-semibold">
        Last {data.log.days} days{showValue && data.log.rows.length > 0 ? ` · about ${money(data.log.totalValue)}` : ""}
      </h2>
      {showValue && data.log.unpriced > 0 ? (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          {data.log.unpriced} entr{data.log.unpriced === 1 ? "y has" : "ies have"} no price yet, so the total is higher than shown.
        </p>
      ) : null}
      {data.log.rows.length === 0 ? <Empty>Nothing logged.</Empty> : null}
      <ul className="flex flex-col gap-2">
        {data.log.rows.map((w) => (
          <li key={w.id} className={`${cardClass} flex items-start justify-between gap-3`}>
            <span className="flex flex-col">
              <span className="font-medium">{w.itemName}</span>
              <span className="text-sm opacity-70">
                {qty(w.qty)} {w.unit ?? ""} · {WASTE_REASON_LABEL[w.reason] ?? w.reason} · {w.at}
              </span>
              {w.note ? <span className="text-sm">{w.note}</span> : null}
            </span>
            {w.value != null ? <span className="shrink-0 font-semibold">{money(w.value)}</span> : null}
          </li>
        ))}
      </ul>
    </SiteShell>
  );
});
