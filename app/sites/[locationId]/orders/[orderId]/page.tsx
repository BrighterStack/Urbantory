import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { OrderEdit } from "@/components/order-edit";
import { Field, SiteShell, buttonClass, cardClass, inputClass, money, qty, secondaryButtonClass, sitePage } from "@/components/ui";
import { STATUS_LABEL, getOrder, listSupplierItems } from "@/lib/data";
import { emailConfigured, isEmail } from "@/lib/email";
import { orderLink, orderText } from "@/lib/order-message";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { approveOrderAction, cancelOrderAction, markSentAction, sendOrderEmailAction, updateOrderAction } from "../actions";

export default sitePage(async function OrderPage({ params, searchParams }: PageProps<"/sites/[locationId]/orders/[orderId]">) {
  const { locationId, orderId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => {
    const order = await getOrder(q, locationId, orderId);
    return { order, products: order ? await listSupplierItems(q, locationId, order.supplierId) : [] };
  });
  const o = data.order;
  if (!o) notFound();
  const base = `/sites/${site.locationId}`;
  const canOrder = can(site, "buyer", "manager", "admin");
  // The supplier's link is built from the address this page was opened on.
  const link = orderLink(await headers(), o.trackingToken);
  // The app sends the email itself when the mail service is connected (never for a demo site).
  const canSendHere = (await emailConfigured()) && !site.isDemo && isEmail(o.supplierEmail);
  const body = orderText(site.name, o, link);
  const subject = `Order from ${site.name}`;
  // An order can be changed until it has gone to the supplier.
  const canEdit = can(site, "buyer", "manager", "admin") && (o.status === "pending_approval" || o.status === "approved");
  const product = (l: { description: string; code: string | null; packDescription: string | null }) => [l.description, l.code, l.packDescription].filter(Boolean).join(" · ");
  const packPrice = (p: { pricedBy: string; lastPrice: number | null; unitsPerPack: number }) => (p.lastPrice == null ? null : p.pricedBy === "weight" ? p.lastPrice * p.unitsPerPack : p.lastPrice);
  const onOrder = new Set(o.lines.map((l) => l.supplierItemId));
  const belowMinimum = o.supplierMinimum != null && o.total < o.supplierMinimum;
  const hidden = (
    <>
      <input type="hidden" name="locationId" value={site.locationId} />
      <input type="hidden" name="orderId" value={o.id} />
    </>
  );

  return (
    <SiteShell site={site} title={o.supplierName} query={await searchParams} back={{ href: `${base}/orders`, label: "Orders" }}>
      <p className="text-sm">
        <span className="font-semibold">{o.isLate ? "Late" : STATUS_LABEL[o.status]}</span>
        <span className="opacity-70">
          {" "}
          · created {o.createdAt}
          {o.expectedDate ? ` · due ${o.expectedDate}` : ""}
        </span>
      </p>

      {o.status === "sent" ? (
        <p className="text-sm">
          {o.confirmedAt ? (
            <span className="font-semibold text-green-700 dark:text-green-400">The supplier confirmed this order on {o.confirmedAt}.</span>
          ) : o.openedAt ? (
            `The supplier opened the order link on ${o.openedAt} but has not confirmed yet.`
          ) : (
            "The supplier has not opened the order link yet."
          )}
        </p>
      ) : null}

      {belowMinimum && o.status !== "received" && o.status !== "cancelled" ? (
        <p role="alert" className="rounded-lg bg-amber-500/15 p-3 text-sm">
          This order is {money(o.total)}, below the supplier&apos;s minimum of {money(o.supplierMinimum)}.
        </p>
      ) : null}

      {canEdit ? (
        <form action={updateOrderAction} className="flex flex-col gap-3">
          {hidden}
          <OrderEdit
            lines={o.lines.map((l) => ({ id: l.id, itemName: l.itemName, product: product(l), packPrice: l.qty > 0 ? l.lineTotal / l.qty : null, qty: l.qty }))}
            products={data.products
              .filter((p) => p.active && !onOrder.has(p.id))
              .map((p) => ({ id: p.id, itemName: p.itemName, product: product(p), packPrice: packPrice(p) }))}
          />
          <div className="flex flex-wrap gap-2">
            <Field label="Delivery date">
              <input name="expectedDate" type="date" defaultValue={o.expectedIso ?? ""} className={inputClass} />
            </Field>
            <div className="min-w-60 flex-1">
              <Field label="Note to the supplier">
                <input name="notes" maxLength={500} defaultValue={o.notes ?? ""} className={inputClass} />
              </Field>
            </div>
          </div>
          <button type="submit" className={secondaryButtonClass}>
            Save changes
          </button>
          <p className="text-xs opacity-70">Amounts are in packs. This order can be changed until it is sent to the supplier.</p>
        </form>
      ) : (
        <>
          <div className="sheet-wrap">
            <table className="sheet min-w-[32rem]">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Product</th>
                  <th className="text-right!">Pack price</th>
                  <th className="text-right!">Packs</th>
                  <th className="text-right!">Total</th>
                </tr>
              </thead>
              <tbody>
                {o.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="px-2! py-1.5! font-medium">{l.itemName}</td>
                    <td className="px-2! text-muted">{product(l)}</td>
                    <td className="whitespace-nowrap px-2! text-right tabular-nums">{l.qty > 0 ? money(l.lineTotal / l.qty) : "—"}</td>
                    <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">{qty(l.qty)}</td>
                    <td className="whitespace-nowrap px-2! text-right tabular-nums">{money(l.lineTotal)}</td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={4} className="px-2! py-1.5! font-semibold">
                    Estimated total
                  </td>
                  <td className="whitespace-nowrap px-2! text-right font-semibold tabular-nums">{money(o.total)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          {o.notes ? <p className="text-sm">Note: {o.notes}</p> : null}
          {o.status === "sent" && can(site, "buyer", "manager", "admin") ? (
            <p className="text-xs opacity-70">This order has gone to the supplier, so it cannot be changed here. To change it, cancel it and make a new one.</p>
          ) : null}
        </>
      )}

      {o.status === "pending_approval" ? (
        can(site, "manager", "admin") ? (
          <form action={approveOrderAction}>
            {hidden}
            <button type="submit" className={`${buttonClass} w-full`}>
              Approve order
            </button>
          </form>
        ) : (
          <p className="text-sm opacity-70">A manager needs to approve this order before it can be sent.</p>
        )
      ) : null}

      {o.status === "approved" && canOrder ? (
        <section className={`${cardClass} flex flex-col gap-3`}>
          <h2 className="font-semibold">Send to the supplier</h2>
          {canSendHere ? (
            <form action={sendOrderEmailAction} className="flex flex-col gap-2">
              {hidden}
              <button type="submit" className={`${buttonClass} w-full`}>
                Send by email to {o.supplierEmail}
              </button>
              <p className="text-sm opacity-70">The app sends it and marks the order as sent. Replies come to your own email address.</p>
            </form>
          ) : null}
          <p className="text-sm opacity-70">
            {canSendHere ? "Or send it yourself: this" : "This"} opens your own email or messages app with the order written out. After you send it, mark it as sent here.
          </p>
          <div className="flex flex-wrap gap-2">
            {o.supplierEmail ? (
              <a
                href={`mailto:${encodeURIComponent(o.supplierEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}
                className={secondaryButtonClass}
              >
                Open email to {o.supplierEmail}
              </a>
            ) : null}
            {o.supplierPhone ? (
              <a href={`sms:${encodeURIComponent(o.supplierPhone)}?&body=${encodeURIComponent(body)}`} className={secondaryButtonClass}>
                Open text to {o.supplierPhone}
              </a>
            ) : null}
          </div>
          {!o.supplierEmail && !o.supplierPhone ? (
            <p className="text-sm">This supplier has no email or phone on file. Add one under Suppliers, or copy the text below.</p>
          ) : null}
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-black/5 p-3 text-sm dark:bg-white/10">{body}</pre>
          <form action={markSentAction} className="flex gap-2">
            {hidden}
            <button type="submit" name="via" value="email" className={`${buttonClass} flex-1`}>
              I sent it by email
            </button>
            <button type="submit" name="via" value="sms" className={`${secondaryButtonClass} flex-1`}>
              I sent it by text
            </button>
          </form>
        </section>
      ) : null}

      {(o.status === "approved" || o.status === "sent") && can(site, "receiver", "buyer", "manager", "admin") ? (
        <Link href={`${base}/receive/order/${o.id}`} className={o.status === "sent" ? buttonClass : secondaryButtonClass}>
          Receive this delivery
        </Link>
      ) : null}

      {["pending_approval", "approved", "sent"].includes(o.status) && canOrder ? (
        <form action={cancelOrderAction}>
          {hidden}
          <button type="submit" className={`${secondaryButtonClass} w-full text-red-700 dark:text-red-400`}>
            Cancel order
          </button>
        </form>
      ) : null}
    </SiteShell>
  );
});
