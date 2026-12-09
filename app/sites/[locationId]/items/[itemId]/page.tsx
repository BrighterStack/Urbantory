import { KeepTyped } from "@/components/keep-typed";
import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage, smallInputClass } from "@/components/ui";
import { COST_GROUPS, comparePrices, getItem, listAreas, listCountUnits, listSuppliers, type SupplierItem } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { saveItemAction, saveSupplierItemAction } from "../actions";

export default sitePage(async function ItemPage({ params, searchParams }: PageProps<"/sites/[locationId]/items/[itemId]">) {
  const { locationId, itemId } = await params;
  const isNew = itemId === "new";
  const { site, data } = await loadSite(locationId, async (q) => ({
    item: isNew ? null : await getItem(q, locationId, itemId),
    areas: (await listAreas(q, locationId)).filter((a) => a.active),
    suppliers: (await listSuppliers(q, locationId)).filter((s) => s.active),
    countUnits: await listCountUnits(q, locationId),
  }));
  const { item, areas, suppliers } = data;
  // The location's list, plus any unit this item already uses that has since left the list.
  const unitChoices = [...new Set([...data.countUnits, ...(item?.units.map((u) => u.unit) ?? [])])];
  if (!isNew && !item) notFound();
  const canEdit = can(site, "buyer", "manager", "admin");
  const base = `/sites/${site.locationId}`;
  const baseUnit = item?.units[0]?.unit ?? "base unit";
  const prices = item ? comparePrices(item.supplierItems) : [];

  return (
    <SiteShell site={site} title={item?.name ?? "New item"} query={await searchParams} back={{ href: `${base}/items`, label: "Items" }}>
      <form action={saveItemAction} className={`${cardClass} flex flex-col gap-4`}>
        <KeepTyped id="item" />
        <input type="hidden" name="locationId" value={site.locationId} />
        {item ? <input type="hidden" name="id" value={item.id} /> : null}
        <fieldset disabled={!canEdit} className="flex flex-col gap-4">
          <Field label="Item name">
            <input name="name" required maxLength={120} defaultValue={item?.name} className={inputClass} />
          </Field>
          <Field label="Cost group" hint="Food cost % leaves out packaging and supplies.">
            <select name="costGroup" required defaultValue={item?.costGroup ?? "food"} className={`${inputClass} capitalize`}>
              {COST_GROUPS.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Category" hint="Optional. For example: dairy, produce, sauces.">
            <input name="category" maxLength={80} defaultValue={item?.category ?? ""} className={inputClass} />
          </Field>

          <div className="flex flex-col gap-2">
            <Field label="Counted in" hint="The smallest unit you count this in. Par and minimum use this unit. An admin sets the list in Settings.">
              <select name="unit1" required defaultValue={item?.units[0]?.unit ?? ""} className={inputClass}>
                <option value="" disabled>
                  Choose a unit
                </option>
                {unitChoices.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </Field>
            <p className="text-sm font-medium">Other units you count it in (optional)</p>
            {[2, 3, 4].map((n) => {
              const u = item?.units[n - 1];
              return (
                <div key={n} className="flex items-end gap-2">
                  <label className="flex-1 text-xs font-medium">
                    Unit
                    <select name={`unit${n}`} defaultValue={u?.unit ?? ""} className={smallInputClass}>
                      <option value="">None</option>
                      {unitChoices.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex-1 text-xs font-medium">
                    Holds how many {baseUnit}
                    <input name={`factor${n}`} type="number" inputMode="decimal" min="0" step="any" defaultValue={u?.factor ?? ""} className={smallInputClass} />
                  </label>
                </div>
              );
            })}
          </div>

          <div className="flex gap-2">
            <Field label="Par" hint="What you want on hand.">
              <input name="par" type="number" inputMode="decimal" min="0" step="any" defaultValue={item?.par ?? ""} className={inputClass} />
            </Field>
            <Field label="Minimum" hint="Never go below this.">
              <input name="min" type="number" inputMode="decimal" min="0" step="any" defaultValue={item?.min ?? ""} className={inputClass} />
            </Field>
          </div>

          <Field label="Price alert (%)" hint="Flag an invoice price that moves more than this. Leave empty to use the site's setting.">
            <input name="priceJumpPct" type="number" inputMode="decimal" min="1" max="500" step="any" defaultValue={item?.priceJumpPct ?? ""} className={inputClass} />
          </Field>

          <div className="flex flex-col gap-2 text-sm font-medium">
            Where it is stored
            {areas.length === 0 ? (
              <span className="font-normal opacity-70">Add storage areas first, then come back to place this item.</span>
            ) : (
              <div className="grid grid-cols-2 gap-2 font-normal">
                {areas.map((a) => (
                  <label key={a.id} className="flex items-center gap-2">
                    <input type="checkbox" name="areaIds" value={a.id} defaultChecked={item?.areaIds.includes(a.id)} className="size-5" />
                    {a.name}
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" name="isCatchWeight" defaultChecked={item?.isCatchWeight} className="size-5" />
              Sold by actual weight (like chicken): weigh it when it arrives
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="requiresTemperature" defaultChecked={item?.requiresTemperature} className="size-5" />
              Cold or frozen: take a temperature when it arrives
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="reviewed" defaultChecked={item?.reviewed ?? true} className="size-5" />
              Checked and correct
            </label>
            {item ? (
              <label className="flex items-center gap-2">
                <input type="checkbox" name="active" defaultChecked={item.active} className="size-5" /> In use
              </label>
            ) : null}
          </div>

          {canEdit ? (
            <button type="submit" className={buttonClass}>
              {item ? "Save item" : "Add item"}
            </button>
          ) : null}
        </fieldset>
      </form>

      {item ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Where you buy it</h2>
          {item.supplierItems.length === 0 ? <Empty>No supplier yet. Add one below so this item can be ordered.</Empty> : null}
          {item.supplierItems.map((si) =>
            canEdit ? (
              <SupplierItemForm key={si.id} locationId={site.locationId} itemId={item.id} baseUnit={baseUnit} suppliers={suppliers} current={si} />
            ) : (
              <div key={si.id} className={cardClass}>
                <div className="font-medium">{si.supplierName}</div>
                <div className="text-sm opacity-70">
                  {si.description}
                  {si.code ? ` · code ${si.code}` : ""} · {qty(si.unitsPerPack)} {baseUnit} per pack · {money(si.lastPrice)}
                  {si.pricedBy === "weight" ? " per lb" : " per pack"}
                </div>
              </div>
            ),
          )}
          {canEdit && suppliers.length > 0 ? (
            <SupplierItemForm locationId={site.locationId} itemId={item.id} baseUnit={baseUnit} suppliers={suppliers} current={null} />
          ) : null}
          {canEdit && suppliers.length === 0 ? <p className="text-sm opacity-70">Add a supplier first.</p> : null}
          {prices.length > 1 ? (
            <div className={`${cardClass} flex flex-col gap-2`}>
              <h3 className="font-semibold">Price per {baseUnit}</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {prices.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3">
                    <span>
                      {p.supplierName} <span className="opacity-70">· {p.description}</span>
                    </span>
                    <span className={p.cheapest ? "font-semibold text-green-700 dark:text-green-400" : ""}>
                      {money(Math.round(p.perUnit * 10000) / 10000)}
                      {p.cheapest ? " · cheapest" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
    </SiteShell>
  );
});

function SupplierItemForm({
  locationId,
  itemId,
  baseUnit,
  suppliers,
  current,
}: {
  locationId: string;
  itemId: string;
  baseUnit: string;
  suppliers: { id: string; name: string }[];
  current: SupplierItem | null;
}) {
  return (
    <form action={saveSupplierItemAction} className={`${cardClass} flex flex-col gap-3 ${current && !current.active ? "opacity-60" : ""}`}>
      <h3 className="font-medium">{current ? current.supplierName : "Add a supplier for this item"}</h3>
      <input type="hidden" name="locationId" value={locationId} />
      <input type="hidden" name="itemId" value={itemId} />
      {current ? <input type="hidden" name="id" value={current.id} /> : null}
      {current ? (
        <input type="hidden" name="supplierId" value={current.supplierId} />
      ) : (
        <Field label="Supplier">
          <select name="supplierId" required className={inputClass}>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Supplier's description">
        <input name="description" required maxLength={200} defaultValue={current?.description ?? ""} className={inputClass} />
      </Field>
      <div className="flex gap-2">
        <Field label="Supplier's code">
          <input name="code" maxLength={60} defaultValue={current?.code ?? ""} className={inputClass} />
        </Field>
        <Field label="Pack size as written">
          <input name="packDescription" maxLength={60} defaultValue={current?.packDescription ?? ""} placeholder="6 x 5 LB" className={inputClass} />
        </Field>
      </div>
      <Field label={`How many ${baseUnit} in one pack`} hint="Used to turn packs into your count unit.">
        <input name="unitsPerPack" type="number" inputMode="decimal" min="0" step="any" required defaultValue={current?.unitsPerPack ?? ""} className={inputClass} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Price ($)">
          <input name="price" type="number" inputMode="decimal" min="0" step="0.0001" defaultValue={current?.lastPrice ?? ""} className={inputClass} />
        </Field>
        <Field label="Price is">
          <select name="pricedBy" defaultValue={current?.pricedBy ?? "pack"} className={inputClass}>
            <option value="pack">per pack</option>
            <option value="weight">per lb</option>
          </select>
        </Field>
      </div>
      {current ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="active" defaultChecked={current.active} className="size-5" /> Still buying this
        </label>
      ) : null}
      <button type="submit" className={current ? secondaryButtonClass : buttonClass}>
        {current ? "Save" : "Add supplier"}
      </button>
    </form>
  );
}
