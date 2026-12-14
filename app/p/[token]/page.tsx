import { notFound } from "next/navigation";
import { buttonClass, cardClass, secondaryButtonClass, sitePage } from "@/components/ui";
import { asServer } from "@/lib/db";
import { openPriceCheck } from "@/lib/price-check";
import { answerPriceCheckAction } from "./actions";

// The page a supplier opens from a price-check message. No sign-in: the long random token in the
// link is the key. It shows the prices we have for what we buy from them, and nothing else.
export const metadata = { title: "Price check", robots: { index: false, follow: false } };

const money = (n: number | null) => (n == null ? "—" : `$${n.toFixed(2)}`);

export default sitePage(async function SupplierPriceCheckPage({ params }: PageProps<"/p/[token]">) {
  const { token } = await params;
  const c = await asServer((q) => openPriceCheck(q, token));
  if (!c) notFound();
  const changed = c.lines.filter((l) => l.newPrice != null);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4">
      <header className="flex flex-col gap-1">
        <p className="text-sm opacity-70">Price check for {c.supplierName}</p>
        <h1 className="text-2xl font-bold">From {c.siteName}</h1>
      </header>

      {c.answered ? (
        <>
          <p role="status" className="rounded-lg bg-green-600/10 p-3 text-sm font-semibold text-green-800 dark:text-green-300">
            {c.noChange ? "Thank you. We have noted that nothing changed." : `Thank you. We have your ${changed.length} new price${changed.length === 1 ? "" : "s"}.`}
          </p>
          {changed.length > 0 ? (
            <ul className={`${cardClass} flex flex-col divide-y divide-black/10 dark:divide-white/15`}>
              {changed.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                  <span className="font-medium">{l.description}</span>
                  <span className="whitespace-nowrap text-sm">
                    {money(l.currentPrice)} → <span className="font-semibold">{money(l.newPrice)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <form action={answerPriceCheckAction} className="flex flex-col gap-4">
          <input type="hidden" name="token" value={token} />
          <p className="text-sm">These are the prices we have for the products we buy from you. If they are all still right, press the button.</p>
          <button type="submit" name="answer" value="none" formNoValidate className={`${buttonClass} w-full`}>
            No changes
          </button>
          <p className="text-sm">Otherwise type the new price next to anything that changed, then press Send at the bottom. Leave the rest empty.</p>
          <ul className={`${cardClass} flex flex-col divide-y divide-black/10 dark:divide-white/15`}>
            {c.lines.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{l.description}</span>
                  <span className="text-sm opacity-70">
                    {[l.code, l.pack].filter(Boolean).join(" · ")}
                    {l.code || l.pack ? " · " : ""}now {money(l.currentPrice)} per {l.per}
                  </span>
                </span>
                <label className="w-28 shrink-0 text-xs font-medium">
                  New price ($)
                  <input
                    name={`price|${l.id}`}
                    type="number"
                    inputMode="decimal"
                    min="0.01"
                    max="99999"
                    step="0.0001"
                    className="w-full rounded-lg border border-line bg-surface px-2 py-2 text-right text-base outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
                  />
                </label>
              </li>
            ))}
          </ul>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Anything else we should know (optional)
            <textarea name="note" maxLength={500} rows={2} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-base font-normal outline-none focus:border-brand" />
          </label>
          <button type="submit" name="answer" value="changes" className={`${secondaryButtonClass} w-full`}>
            Send the new prices
          </button>
        </form>
      )}
    </main>
  );
});
