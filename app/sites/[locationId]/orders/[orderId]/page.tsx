import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteShell, buttonClass, cardClass, money, qty, secondaryButtonClass, sitePage, smallInputClass } from "@/components/ui";
import { STATUS_LABEL, getOrder } from "@/lib/data";
import { emailConfigured, isEmail } from "@/lib/email";
import { orderLink, orderText } from "@/lib/order-message";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { approveOrderAction, cancelOrderAction, markSentAction, sendOrderEmailAction, updateOrderAction } from "../actions";

export default sitePage(async function OrderPage({ params, searchParams }: PageProps<"/sites/[locationId]/orders/[orderId]">) {
  const { locationId, orderId } = await params;
  const { site, data: o } = await loadSite(locationId, (q) => getOrder(q, locationId, orderId));
  if (!o) notFound();
  const base = `/sites/${site.locationId}`;
  const canOrder = can(site, "buyer", "manager", "admin");
  // The supplier's link is built from the address this page was opened on.
  const link = orderLink(await headers(), o.trackingToken);
  // The app sends the email itself when the mail service is connected (never for a demo site).
  const canSendHere = (await emailConfigured()) && !site.isDemo && isEmail(o.supplierEmail);
  const body = orderText(site.name, o, link);
  const subject = `Order from ${site.name}`;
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

      <ul className={`${cardClass} flex flex-col divide-y divide-black/10 dark:divide-white/15`}>
        {o.lines.map((l) => (
          <li key={l.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
            <span className="flex flex-col">
              <span className="font-medium">{l.itemName}</span>
              <span className="text-sm opacity-70">
                {l.description}
                {l.code ? ` · ${l.code}` : ""}
                {l.packDescription ? ` · ${l.packDescription}` : ""}
              </span>
            </span>
            <span className="text-right text-sm">
              <span className="block font-semibold">{qty(l.qty)} {l.qty === 1 ? "pack" : "packs"}</span>
              <span className="block opacity-70">{money(l.lineTotal)}</span>
            </span>
          </li>
        ))}
        <li className="flex justify-between pt-2 font-semibold">
          <span>Estimated total</span>
          <span>{money(o.total)}</span>
        </li>
      </ul>
      {o.notes ? <p className="text-sm">Note: {o.notes}</p> : null}

      {canOrder && (o.status === "pending_approval" || o.status === "approved") ? (
        <details className={cardClass}>
          <summary className="cursor-pointer font-semibold">Change amounts</summary>
          <form action={updateOrderAction} className="mt-3 flex flex-col gap-2">
            {hidden}
            <p className="text-sm opacity-70">Amounts are in packs. Enter 0 to take an item off the order.</p>
            {o.lines.map((l) => (
              <label key={l.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0">{l.itemName}</span>
                <input name={`line|${l.id}`} type="number" inputMode="decimal" min="0" step="any" required defaultValue={l.qty} className={`${smallInputClass} w-24`} />
              </label>
            ))}
            <button type="submit" className={secondaryButtonClass}>
              Save changes
            </button>
          </form>
        </details>
      ) : null}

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
