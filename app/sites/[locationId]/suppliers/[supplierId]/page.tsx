import { KeepTyped } from "@/components/keep-typed";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, sitePage } from "@/components/ui";
import { STATUS_LABEL, getSupplier, getSupplierMoney, listSupplierItems, listSupplierOrders } from "@/lib/data";
import { getOrderPlan } from "@/lib/order-plan";
import { dayLabel } from "@/lib/ordering";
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
    if (isNew) return { supplier: null, products: [], plan: null, orders: [], spend: null };
    const supplier = await getSupplier(q, locationId, supplierId);
    if (!supplier) return { supplier, products: [], plan: null, orders: [], spend: null };
    return {
      supplier,
      products: await listSupplierItems(q, locationId, supplierId),
      plan: supplier.active ? await getOrderPlan(q, locationId, supplierId) : null,
      orders: await listSupplierOrders(q, locationId, supplierId),
      spend: await getSupplierMoney(q, locationId, supplierId),
    };
  });
  const { supplier: s, products, plan, orders, spend } = data;
  const lastOrdered = new Map((plan?.lines ?? []).map((l) => [l.supplierItemId, l]));
  const needNow = (plan?.lines ?? []).filter((l) => l.suggested > 0).length;
  const seesMoney = can(site, "buyer", "manager", "admin");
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
      {s && plan ? (
        <section className="grid grid-cols-2 gap-2 text-sm">
          <div className={cardClass}>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Next order</p>
            <p className="text-base font-semibold">{plan.schedule.orderInDays === 0 ? "Today" : dayLabel(plan.schedule.orderDate)}</p>
            <p className="text-muted">{s.cutoffTime ? `by ${s.cutoffTime}` : "no cutoff set"}</p>
          </div>
          <div className={cardClass}>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">It would arrive</p>
            <p className="text-base font-semibold">{dayLabel(plan.schedule.deliveryDate)}</p>
            <p className="text-muted">then {dayLabel(plan.schedule.nextDeliveryDate)}</p>
          </div>
          <div className={cardClass}>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Last order</p>
            <p className="text-base font-semibold">{orders[0] ? orders[0].createdAt : "None yet"}</p>
            <p className="text-muted">{orders[0] ? `${money(orders[0].total)} · ${orders[0].isLate ? "late" : STATUS_LABEL[orders[0].status].toLowerCase()}` : "—"}</p>
          </div>
          <div className={cardClass}>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">{seesMoney ? "Billed, last 30 days" : "Needs ordering"}</p>
            <p className="text-base font-semibold">{seesMoney && spend ? money(spend.spend30) : needNow}</p>
            <p className="text-muted">
              {seesMoney && spend
                ? `${spend.invoices30} invoice${spend.invoices30 === 1 ? "" : "s"}${spend.openCredits ? ` · ${money(spend.openCreditAmount)} in credits owed` : ""}`
                : "items"}
            </p>
          </div>
          {canEdit && needNow > 0 ? (
            <Link href={`${base}/orders/new/${s.id}`} className={`${buttonClass} col-span-2 text-center`}>
              {needNow} item{needNow === 1 ? "" : "s"} to order from them
            </Link>
          ) : null}
        </section>
      ) : null}

      {s && orders.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Recent orders</h2>
          <ul className="rows">
            {orders.map((o) => (
              <li key={o.id}>
                <Link href={`${base}/orders/${o.id}`} className={`${cardClass} flex items-center justify-between gap-3`}>
                  <span className="flex flex-col">
                    <span className="font-medium">{o.createdAt}</span>
                    <span className="text-sm opacity-70">
                      {o.lineCount} line{o.lineCount === 1 ? "" : "s"} · {money(o.total)}
                      {o.expectedDate ? ` · due ${o.expectedDate}` : ""}
                    </span>
                  </span>
                  <span className={`text-right text-sm font-semibold ${o.isLate ? "text-red-600 dark:text-red-400" : ""}`}>{o.isLate ? "Late" : STATUS_LABEL[o.status]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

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
          {products.length > 0 ? (
            <div className="sheet-wrap">
              <table className="sheet min-w-[40rem]">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Their description</th>
                    <th>Code</th>
                    <th>Pack</th>
                    <th className="num">Price</th>
                    <th>Last ordered</th>
                    <th className="num">On hand</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => {
                    const last = lastOrdered.get(p.id);
                    return (
                      <tr key={p.id} className={p.active ? "" : "off"}>
                        <td className="text font-medium">
                          <Link href={`${base}/items/${p.itemId}`} className="hover:underline">
                            {p.itemName}
                          </Link>
                        </td>
                        <td className="text">{p.description}</td>
                        <td className="text whitespace-nowrap">{p.code ?? "—"}</td>
                        <td className="text whitespace-nowrap">{p.packDescription ?? `${qty(p.unitsPerPack)} per pack`}</td>
                        <td className="text num whitespace-nowrap">
                          {money(p.lastPrice)}
                          <span className="text-muted">{p.pricedBy === "weight" ? " /lb" : ""}</span>
                        </td>
                        <td className="text whitespace-nowrap">
                          {last?.lastOrder ? `${last.lastOrder.date} · ${qty(last.lastOrder.qty)} pack${last.lastOrder.qty === 1 ? "" : "s"}` : last ? "Never" : "—"}
                        </td>
                        <td className="text num">{last?.counted ? qty(last.onHand) : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}
    </SiteShell>
  );
});
