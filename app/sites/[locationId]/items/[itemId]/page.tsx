import { KeepTyped } from "@/components/keep-typed";
import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage, smallInputClass } from "@/components/ui";
import { COST_GROUPS, comparePrices, getItem, listAreas, listCountUnits, listSuppliers } from "@/lib/data";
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
          <Field label="Cost group" hint="Spend reports keep food and drink apart from packaging and supplies.">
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
          {canEdit && suppliers.length === 0 ? <p className="text-sm opacity-70">Add a supplier first.</p> : null}
          {item.supplierItems.length > 0 || (canEdit && suppliers.length > 0) ? (
            <div className="sheet-wrap">
              <table className="sheet min-w-[46rem]">
                <thead>
                  <tr>
                    <th>Supplier</th>
                    <th>Their description</th>
                    <th>Code</th>
                    <th>Pack as written</th>
                    <th className="num">{baseUnit} / pack</th>
                    <th className="num">Price</th>
                    <th>Per</th>
                    <th className="num">Per {baseUnit}</th>
                    {canEdit ? <th>Buying</th> : null}
                    {canEdit ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {item.supplierItems.map((si) => {
                    const per = prices.find((p) => p.id === si.id);
                    const perUnit = per ? (
                      <span className={per.cheapest && prices.length > 1 ? "font-semibold text-green-700 dark:text-green-400" : ""}>
                        {money(Math.round(per.perUnit * 10000) / 10000)}
                        {per.cheapest && prices.length > 1 ? " ✓" : ""}
                      </span>
                    ) : (
                      "—"
                    );
                    const f = `si-${si.id}`;
                    return canEdit ? (
                      <tr key={si.id} className={si.active ? "" : "off"}>
                        <td className="text font-medium whitespace-nowrap">{si.supplierName}</td>
                        <td>
                          <input form={f} name="description" required maxLength={200} defaultValue={si.description} aria-label="Supplier's description" />
                        </td>
                        <td className="w-28">
                          <input form={f} name="code" maxLength={60} defaultValue={si.code ?? ""} aria-label="Supplier's code" />
                        </td>
                        <td className="w-32">
                          <input form={f} name="packDescription" maxLength={60} defaultValue={si.packDescription ?? ""} aria-label="Pack size as written" />
                        </td>
                        <td className="num w-24">
                          <input form={f} name="unitsPerPack" type="number" inputMode="decimal" min="0" step="any" required defaultValue={si.unitsPerPack} aria-label={`How many ${baseUnit} in one pack`} />
                        </td>
                        <td className="num w-24">
                          <input form={f} name="price" type="number" inputMode="decimal" min="0" step="0.0001" defaultValue={si.lastPrice ?? ""} aria-label="Price" />
                        </td>
                        <td className="w-24">
                          <select form={f} name="pricedBy" defaultValue={si.pricedBy} aria-label="Price is">
                            <option value="pack">pack</option>
                            <option value="weight">lb</option>
                          </select>
                        </td>
                        <td className="text num whitespace-nowrap">{perUnit}</td>
                        <td className="text text-center">
                          <input form={f} type="checkbox" name="active" defaultChecked={si.active} aria-label="Still buying this" />
                        </td>
                        <td className="text">
                          <form id={f} action={saveSupplierItemAction}>
                            <input type="hidden" name="locationId" value={site.locationId} />
                            <input type="hidden" name="itemId" value={item.id} />
                            <input type="hidden" name="id" value={si.id} />
                            <input type="hidden" name="supplierId" value={si.supplierId} />
                            <button type="submit" className={secondaryButtonClass}>
                              Save
                            </button>
                          </form>
                        </td>
                      </tr>
                    ) : (
                      <tr key={si.id} className={si.active ? "" : "off"}>
                        <td className="text font-medium whitespace-nowrap">{si.supplierName}</td>
                        <td className="text">{si.description}</td>
                        <td className="text">{si.code ?? "—"}</td>
                        <td className="text">{si.packDescription ?? "—"}</td>
                        <td className="text num">{qty(si.unitsPerPack)}</td>
                        <td className="text num">{money(si.lastPrice)}</td>
                        <td className="text">{si.pricedBy === "weight" ? "lb" : "pack"}</td>
                        <td className="text num whitespace-nowrap">{perUnit}</td>
                      </tr>
                    );
                  })}
                  {canEdit && suppliers.length > 0 ? (
                    <tr className="new">
                      <td>
                        <select form="si-new" name="supplierId" required aria-label="Supplier" defaultValue="">
                          <option value="" disabled>
                            Add a supplier…
                          </option>
                          {suppliers.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input form="si-new" name="description" required maxLength={200} placeholder="As on their invoice" aria-label="Supplier's description" />
                      </td>
                      <td className="w-28">
                        <input form="si-new" name="code" maxLength={60} placeholder="Code" aria-label="Supplier's code" />
                      </td>
                      <td className="w-32">
                        <input form="si-new" name="packDescription" maxLength={60} placeholder="6 x 5 LB" aria-label="Pack size as written" />
                      </td>
                      <td className="num w-24">
                        <input form="si-new" name="unitsPerPack" type="number" inputMode="decimal" min="0" step="any" required placeholder="30" aria-label={`How many ${baseUnit} in one pack`} />
                      </td>
                      <td className="num w-24">
                        <input form="si-new" name="price" type="number" inputMode="decimal" min="0" step="0.0001" placeholder="0.00" aria-label="Price" />
                      </td>
                      <td className="w-24">
                        <select form="si-new" name="pricedBy" defaultValue="pack" aria-label="Price is">
                          <option value="pack">pack</option>
                          <option value="weight">lb</option>
                        </select>
                      </td>
                      <td />
                      <td />
                      <td className="text">
                        <form id="si-new" action={saveSupplierItemAction}>
                          <input type="hidden" name="locationId" value={site.locationId} />
                          <input type="hidden" name="itemId" value={item.id} />
                          <button type="submit" className={`${buttonClass} px-3 py-1.5 text-[13px]`}>
                            Add
                          </button>
                        </form>
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : null}
          {canEdit ? (
            <p className="text-xs text-muted">
              “{baseUnit} / pack” turns the supplier&apos;s packs into your count unit. “Per {baseUnit}” compares suppliers fairly, whatever their pack size; ✓ marks the cheapest.
            </p>
          ) : null}
        </section>
      ) : null}
    </SiteShell>
  );
});
