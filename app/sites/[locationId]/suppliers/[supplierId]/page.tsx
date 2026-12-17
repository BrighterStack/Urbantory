import { KeepTyped } from "@/components/keep-typed";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, sitePage } from "@/components/ui";
import { STATUS_LABEL, getSupplier, getSupplierMoney, listSupplierItems, listSupplierOrders } from "@/lib/data";
import { getOrderPlan } from "@/lib/order-plan";
import { dayLabel } from "@/lib/ordering";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { headers } from "next/headers";
import { appOrigin } from "@/lib/order-message";
import { PRICE_CHECK_CHOICES, getPriceCheckStatus, priceCheckLink, priceCheckText, rhythmLabel } from "@/lib/price-check";
import { askPricesAction, closePriceCheckAction, priceCheckRhythmAction, priceCheckSentAction, saveSupplierAction } from "../actions";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default sitePage(async function SupplierPage({
  params,
  searchParams,
}: PageProps<"/sites/[locationId]/suppliers/[supplierId]">) {
  const { locationId, supplierId } = await params;
  const isNew = supplierId === "new";
  const { site, data } = await loadSite(locationId, async (q) => {
    if (isNew) return { supplier: null, products: [], plan: null, orders: [], spend: null, prices: null };
    const supplier = await getSupplier(q, locationId, supplierId);
    if (!supplier) return { supplier, products: [], plan: null, orders: [], spend: null, prices: null };
    return {
      supplier,
      prices: await getPriceCheckStatus(q, locationId, supplierId),
      products: await listSupplierItems(q, locationId, supplierId),
      plan: supplier.active ? await getOrderPlan(q, locationId, supplierId) : null,
      orders: await listSupplierOrders(q, locationId, supplierId),
      spend: await getSupplierMoney(q, locationId, supplierId),
    };
  });
  const { supplier: s, products, plan, orders, spend, prices } = data;
  const pc = prices?.last ?? null;
  const origin = pc && !pc.answeredAt ? appOrigin(await headers()) : null;
  const pcMessage = pc && origin ? priceCheckText(site.name, prices!.pricedProducts, priceCheckLink(origin, pc.token)) : null;
  const pcChanges = pc?.lines.filter((l) => l.newPrice != null) ?? [];
  const pcHidden = (
    <>
      <input type="hidden" name="locationId" value={site.locationId} />
      <input type="hidden" name="supplierId" value={s?.id ?? ""} />
    </>
  );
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

      {s && prices && seesMoney ? (
        <section className={`${cardClass} flex flex-col gap-3`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">Price check</h2>
            <span className={`text-sm ${prices.due ? "font-semibold text-amber-700 dark:text-amber-400" : "text-muted"}`}>
              {prices.days === 0 ? "Only when you ask" : prices.due ? "Due now" : rhythmLabel(prices.days).toLowerCase()}
            </span>
          </div>
          <p className="text-sm opacity-70">
            Asks this supplier to confirm the prices of the {prices.pricedProducts} product{prices.pricedProducts === 1 ? "" : "s"} you buy from them. They open a link and press &quot;No changes&quot;, or
            type the prices that moved. Nothing changes here until you apply their answer.
          </p>

          {pc ? (
            <p className="text-sm">
              <span className="font-medium">Last asked {pc.createdAt}.</span>{" "}
              {pc.answeredAt
                ? pc.noChange
                  ? `They answered ${pc.answeredAt}: no changes.`
                  : `They answered ${pc.answeredAt}${pc.closed ? (pc.applied ? ": new prices applied." : ": set aside.") : "."}`
                : pc.sentVia
                  ? `${pc.sentVia === "email" ? "Emailed" : "Sent by you"}; ${pc.opened ? "opened, no answer yet." : "not opened yet."}`
                  : "Not sent yet."}
              {pc.note ? <span className="block opacity-70">Their note: {pc.note}</span> : null}
            </p>
          ) : null}

          {pc && pc.answeredAt && !pc.closed && pcChanges.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div className="sheet-wrap">
                <table className="sheet">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th className="num">Was</th>
                      <th className="num">Now</th>
                      <th className="num">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pcChanges.map((l) => {
                      const pct = l.currentPrice ? Math.round(((l.newPrice! - l.currentPrice) / l.currentPrice) * 1000) / 10 : null;
                      return (
                        <tr key={l.id}>
                          <td className="text font-medium">{l.description}</td>
                          <td className="text num">{money(l.currentPrice)}</td>
                          <td className="text num font-semibold">{money(l.newPrice)}</td>
                          <td className={`text num ${pct != null && pct > 0 ? "text-red-600 dark:text-red-400" : ""}`}>{pct != null ? `${pct > 0 ? "+" : ""}${pct}%` : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap gap-2">
                <form action={closePriceCheckAction}>
                  {pcHidden}
                  <input type="hidden" name="checkId" value={pc.id} />
                  <input type="hidden" name="apply" value="1" />
                  <button type="submit" className={buttonClass}>
                    Use these prices
                  </button>
                </form>
                <form action={closePriceCheckAction}>
                  {pcHidden}
                  <input type="hidden" name="checkId" value={pc.id} />
                  <button type="submit" className="rounded-xl border border-line px-4 py-3 text-base">
                    Set aside
                  </button>
                </form>
              </div>
            </div>
          ) : null}

          {pc && !pc.answeredAt && pcMessage ? (
            <details open={!pc.sentVia} className="rounded-xl border border-line p-3 text-sm">
              <summary className="cursor-pointer font-medium">{pc.sentVia ? "The message, to send again" : "Send this message to the supplier"}</summary>
              <div className="mt-2 flex flex-col gap-2">
                <pre className="whitespace-pre-wrap rounded-lg bg-black/5 p-3 font-sans dark:bg-white/10">{pcMessage}</pre>
                <div className="flex flex-wrap gap-2">
                  {s.email ? (
                    <a href={`mailto:${encodeURIComponent(s.email)}?subject=${encodeURIComponent(`Price check from ${site.name}`)}&body=${encodeURIComponent(pcMessage)}`} className="rounded-xl border border-line px-4 py-3">
                      Open email to {s.email}
                    </a>
                  ) : null}
                  {s.phone ? (
                    <a href={`sms:${encodeURIComponent(s.phone)}?&body=${encodeURIComponent(pcMessage)}`} className="rounded-xl border border-line px-4 py-3">
                      Open text to {s.phone}
                    </a>
                  ) : null}
                  {!pc.sentVia ? (
                    <form action={priceCheckSentAction}>
                      {pcHidden}
                      <input type="hidden" name="checkId" value={pc.id} />
                      <button type="submit" className="rounded-xl border border-line px-4 py-3">
                        I sent it
                      </button>
                    </form>
                  ) : null}
                </div>
              </div>
            </details>
          ) : null}

          <div className="flex flex-wrap items-end gap-3">
            {prices.pricedProducts > 0 ? (
              <form action={askPricesAction}>
                {pcHidden}
                <button type="submit" className={prices.due || !pc ? buttonClass : "rounded-xl border border-line px-4 py-3 text-base"}>
                  Ask for prices now
                </button>
              </form>
            ) : (
              <p className="text-sm opacity-70">No product from this supplier has a price yet, so there is nothing to ask about.</p>
            )}
            <form action={priceCheckRhythmAction} className="flex items-end gap-2">
              {pcHidden}
              <label className="text-xs font-medium">
                How often to ask
                <select name="days" defaultValue={prices.supplierDays ?? ""} className={inputClass}>
                  <option value="">Same as the location ({rhythmLabel(prices.locationDays).toLowerCase()})</option>
                  {PRICE_CHECK_CHOICES.map((c) => (
                    <option key={c.days} value={c.days}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="rounded-xl border border-line px-4 py-3 text-base">
                Save
              </button>
            </form>
          </div>
        </section>
      ) : null}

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
