import { KeepTyped } from "@/components/keep-typed";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, sitePage } from "@/components/ui";
import { getSupplier, listSupplierItems } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { saveSupplierAction } from "../actions";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default sitePage(async function SupplierPage({
  params,
  searchParams,
}: PageProps<"/sites/[locationId]/suppliers/[supplierId]">) {
  const { locationId, supplierId } = await params;
  const isNew = supplierId === "new";
  const { site, data } = await loadSite(locationId, async (q) => {
    if (isNew) return { supplier: null, products: [] };
    const supplier = await getSupplier(q, locationId, supplierId);
    return { supplier, products: supplier ? await listSupplierItems(q, locationId, supplierId) : [] };
  });
  const { supplier: s, products } = data;
  if (!isNew && !s) notFound();
  const canEdit = can(site, "buyer", "manager", "admin");
  const base = `/sites/${site.locationId}`;

  return (
    <SiteShell
      site={site}
      title={s?.name ?? "New supplier"}
      query={await searchParams}
      back={{ href: `${base}/suppliers`, label: "Suppliers" }}
    >
      <form action={saveSupplierAction} className={`${cardClass} flex flex-col gap-4`}>
        <KeepTyped id="supplier" />
        <input type="hidden" name="locationId" value={site.locationId} />
        {s ? <input type="hidden" name="id" value={s.id} /> : null}
        <fieldset disabled={!canEdit} className="flex flex-col gap-4">
          <Field label="Supplier name">
            <input name="name" required maxLength={120} defaultValue={s?.name} className={inputClass} />
          </Field>
          <Field label="Contact person">
            <input name="contactName" maxLength={120} defaultValue={s?.contactName ?? ""} className={inputClass} />
          </Field>
          <Field label="Email for orders">
            <input name="email" type="email" inputMode="email" defaultValue={s?.email ?? ""} className={inputClass} />
          </Field>
          <Field label="Phone">
            <input name="phone" type="tel" inputMode="tel" defaultValue={s?.phone ?? ""} className={inputClass} />
          </Field>
          <Field label="How they take orders">
            <select name="orderMethod" defaultValue={s?.orderMethod ?? ""} className={inputClass}>
              <option value="">Not set</option>
              <option value="email">Email</option>
              <option value="sms">Text message</option>
            </select>
          </Field>
          <div className="flex flex-col gap-2 text-sm font-medium">
            Days you can order
            <div className="grid grid-cols-2 gap-2 font-normal">
              {DAYS.map((day, index) => (
                <label key={day} className="flex items-center gap-2">
                  <input type="checkbox" name="orderDays" value={index} defaultChecked={s?.orderDays.includes(index)} className="size-5" />
                  {day}
                </label>
              ))}
            </div>
          </div>
          <Field label="Order cutoff time" hint="Orders placed after this time get a warning.">
            <input name="cutoffTime" type="time" defaultValue={s?.cutoffTime ?? ""} className={inputClass} />
          </Field>
          <Field label="Days until delivery" hint="How many days after you order it arrives. 0 = same day, 1 = next day. Used to work out how long an order has to last.">
            <input name="leadDays" type="number" inputMode="numeric" min="0" max="14" step="1" required defaultValue={s?.leadDays ?? 1} className={inputClass} />
          </Field>
          <Field label="Minimum order ($)">
            <input name="minimumOrder" type="number" inputMode="decimal" min="0" step="0.01" defaultValue={s?.minimumOrder ?? ""} className={inputClass} />
          </Field>
          <Field
            label="Code prefixes"
            hint="Letters this supplier adds in front of product codes on invoices (for example BA). Separate with commas. Leave blank if none."
          >
            <input name="codePrefixes" defaultValue={s?.codePrefixes.join(", ") ?? ""} className={inputClass} />
          </Field>
          {s ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="active" defaultChecked={s.active} className="size-5" /> In use
            </label>
          ) : null}
          {canEdit ? (
            <button type="submit" className={buttonClass}>
              {s ? "Save supplier" : "Add supplier"}
            </button>
          ) : null}
        </fieldset>
      </form>

      {s ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Products from this supplier</h2>
          {products.length === 0 ? (
            <Empty>None yet. Open an item and add this supplier under &quot;Where you buy it&quot;.</Empty>
          ) : null}
          <ul className="rows">
            {products.map((p) => (
              <li key={p.id}>
                <Link href={`${base}/items/${p.itemId}`} className={`${cardClass} flex flex-col gap-1 hover:bg-black/5 dark:hover:bg-white/10 ${p.active ? "" : "opacity-50"}`}>
                  <span className="font-medium">{p.itemName}</span>
                  <span className="text-sm opacity-70">
                    {p.description}
                    {p.code ? ` · code ${p.code}` : ""}
                    {p.packDescription ? ` · ${p.packDescription}` : ""} · {qty(p.unitsPerPack)} per pack ·{" "}
                    {money(p.lastPrice)}
                    {p.pricedBy === "weight" ? " per lb" : " per pack"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </SiteShell>
  );
});
