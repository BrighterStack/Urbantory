import { notFound } from "next/navigation";
import { cardClass, qty, sitePage } from "@/components/ui";
import { openSupplierOrder } from "@/lib/data";
import { asServer } from "@/lib/db";
import { buttonClass } from "@/components/ui";
import { confirmOrderAction } from "./actions";

// The page a supplier opens from the link in an order message. No sign-in: the long random token
// in the link is the key. It shows that one order (no prices) and nothing else.
export const metadata = { title: "Order", robots: { index: false, follow: false } };

export default sitePage(async function SupplierOrderPage({ params }: PageProps<"/o/[token]">) {
  const { token } = await params;
  const o = await asServer((q) => openSupplierOrder(q, token));
  if (!o) notFound();

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4">
      <header className="flex flex-col gap-1">
        <p className="text-sm opacity-70">Order for {o.supplierName}</p>
        <h1 className="text-2xl font-bold">From {o.siteName}</h1>
        {o.expectedDate ? <p className="text-sm">For delivery: {o.expectedDate}</p> : null}
      </header>
      {o.status === "cancelled" ? (
        <p role="alert" className="rounded-lg bg-red-500/15 p-3 text-sm font-semibold">
          This order was cancelled. Please do not deliver it.
        </p>
      ) : null}
      <ul className={`${cardClass} flex flex-col divide-y divide-black/10 dark:divide-white/15`}>
        {o.lines.map((l, i) => (
          <li key={i} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
            <span className="flex flex-col">
              <span className="font-medium">{l.description}</span>
              <span className="text-sm opacity-70">{[l.code, l.packDescription].filter(Boolean).join(" · ")}</span>
            </span>
            <span className="text-lg font-semibold">{qty(l.qty)}</span>
          </li>
        ))}
      </ul>
      {o.notes ? <p className="text-sm">Note: {o.notes}</p> : null}
      {o.confirmed ? (
        <p role="status" className="rounded-lg bg-green-600/10 p-3 text-sm font-semibold text-green-800 dark:text-green-300">
          Confirmed. Thank you.
        </p>
      ) : o.status === "sent" ? (
        <form action={confirmOrderAction} className="flex flex-col gap-2">
          <input type="hidden" name="token" value={token} />
          <button type="submit" className={`${buttonClass} w-full`}>
            Confirm this order
          </button>
          <p className="text-sm opacity-70">If something is not available, reply to the message you received.</p>
        </form>
      ) : null}
    </main>
  );
});
