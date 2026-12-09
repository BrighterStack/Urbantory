import { notFound } from "next/navigation";
import { SiteShell, cardClass, qty, sitePage } from "@/components/ui";
import { getReceipt } from "@/lib/data";
import { loadSite } from "@/lib/site";

const PROBLEM_LABEL: Record<string, string> = {
  short: "Short",
  damaged: "Damaged",
  wrong_item: "Wrong item",
  substitution: "Substitution",
  refused: "Refused (sent back)",
};

export default sitePage(async function ReceiptPage({ params, searchParams }: PageProps<"/sites/[locationId]/receive/[receiptId]">) {
  const { locationId, receiptId } = await params;
  const { site, data: r } = await loadSite(locationId, (q) => getReceipt(q, locationId, receiptId));
  if (!r) notFound();
  const base = `/sites/${site.locationId}/receive`;
  const photo = (id: string, alt: string) => (
    <a key={id} href={`${base}/photo/${id}`} target="_blank" rel="noreferrer">
      {/* eslint-disable-next-line @next/next/no-img-element -- private photo served by our own signed-in route */}
      <img src={`${base}/photo/${id}`} alt={alt} loading="lazy" className="h-28 w-28 rounded-lg border border-black/10 object-cover dark:border-white/15" />
    </a>
  );

  return (
    <SiteShell site={site} title={r.supplierName} query={await searchParams} back={{ href: base, label: "Receive" }}>
      <p className="text-sm opacity-70">
        Received {r.receivedAt}
        {r.receiverName ? ` by ${r.receiverName}` : ""}
      </p>
      <ul className="flex flex-col gap-2">
        {r.lines.map((l) => (
          <li key={l.id} className={`${cardClass} flex flex-col gap-2`}>
            <div className="flex items-center justify-between gap-3">
              <span className="flex flex-col">
                <span className="font-medium">{l.itemName}</span>
                <span className="text-sm opacity-70">
                  {l.description}
                  {l.qtyOrdered != null ? ` · ordered ${qty(l.qtyOrdered)}` : ""}
                  {l.weightLb != null ? ` · ${qty(l.weightLb)} lb` : ""}
                  {l.temperatureF != null ? ` · ${qty(l.temperatureF)}°F` : ""}
                </span>
              </span>
              <span className="text-lg font-semibold">{qty(l.qtyReceived)}</span>
            </div>
            {l.problem ? (
              <p className="text-sm font-semibold text-red-600 dark:text-red-400">
                {PROBLEM_LABEL[l.problem] ?? l.problem}
                {l.note ? <span className="font-normal"> · {l.note}</span> : null}
              </p>
            ) : null}
            {l.photoIds.length > 0 ? <div className="flex flex-wrap gap-2">{l.photoIds.map((id) => photo(id, `Photo of ${l.itemName}`))}</div> : null}
          </li>
        ))}
      </ul>
      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">Driver&apos;s paperwork</h2>
        {r.paperworkPhotoIds.length > 0 ? (
          <div className="flex flex-wrap gap-2">{r.paperworkPhotoIds.map((id) => photo(id, "Driver's paperwork"))}</div>
        ) : (
          <p className="text-sm opacity-70">No photo was taken.</p>
        )}
      </section>
    </SiteShell>
  );
});
