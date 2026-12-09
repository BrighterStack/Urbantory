import Link from "next/link";
import { SiteShell, cardClass, sitePage } from "@/components/ui";
import { getSiteSummary } from "@/lib/data";
import { can } from "@/lib/db";
import { raiseDueAlerts } from "@/lib/invoices/data";
import { loadSite } from "@/lib/site";

export default sitePage(async function SiteHome({ params, searchParams }: PageProps<"/sites/[locationId]">) {
  const { locationId } = await params;
  const { site, data: s } = await loadSite(locationId, async (q) => {
    await raiseDueAlerts(q, locationId);
    return getSiteSummary(q, locationId);
  });
  const base = `/sites/${site.locationId}`;
  const canEditCatalog = can(site, "buyer", "manager", "admin");

  const setup = [
    { done: s.areas > 0, label: "Add your storage areas", href: `${base}/areas`, who: can(site, "manager", "admin") },
    { done: s.suppliers > 0, label: "Add your suppliers", href: `${base}/suppliers`, who: canEditCatalog },
    { done: s.items > 0, label: "Add your items", href: `${base}/items`, who: canEditCatalog },
  ];
  const setupLeft = setup.filter((step) => !step.done);

  const tiles = [
    {
      show: can(site, "counter", "manager", "admin"),
      href: `${base}/count`,
      title: "Count",
      detail: s.areas === 0 ? "No storage areas yet" : `${s.areasCountedToday} of ${s.areas} areas counted today`,
    },
    {
      show: can(site, "buyer", "manager", "admin"),
      href: `${base}/orders`,
      title: "Order",
      detail:
        `${s.belowPar} item${s.belowPar === 1 ? "" : "s"} below par` +
        (s.ordersWaitingApproval ? ` · ${s.ordersWaitingApproval} waiting for approval` : ""),
    },
    {
      show: can(site, "receiver", "buyer", "manager", "admin"),
      href: `${base}/receive`,
      title: "Receive",
      detail:
        `${s.deliveriesExpected} deliver${s.deliveriesExpected === 1 ? "y" : "ies"} expected` +
        (s.deliveriesLate ? ` · ${s.deliveriesLate} late` : ""),
    },
    { show: can(site, "buyer", "manager", "admin"), href: `${base}/invoices`, title: "Invoices", detail: "Upload, check and post" },
    { show: can(site, "buyer", "manager", "admin"), href: `${base}/food-cost`, title: "Food cost", detail: "Food cost % and what moved it" },
    { show: true, href: `${base}/recipes`, title: "Recipes", detail: "Plate cost per dish" },
    {
      show: can(site, "buyer", "manager", "admin"),
      href: `${base}/credits`,
      title: "Credits",
      detail: `${s.openCredits} to request`,
    },
    { show: true, href: `${base}/alerts`, title: "Alerts", detail: "Shortages, price jumps, held invoices" },
    { show: true, href: `${base}/items`, title: "Items", detail: `${s.items} item${s.items === 1 ? "" : "s"}` },
    { show: true, href: `${base}/suppliers`, title: "Suppliers", detail: `${s.suppliers} supplier${s.suppliers === 1 ? "" : "s"}` },
    { show: true, href: `${base}/areas`, title: "Storage areas", detail: `${s.areas} area${s.areas === 1 ? "" : "s"}` },
    { show: site.isAdmin, href: `${base}/manage`, title: "Manage", detail: "People and site settings" },
  ].filter((t) => t.show);

  return (
    <SiteShell site={site} title={site.name} query={await searchParams} back={{ href: "/", label: "All sites" }}>
      {setupLeft.length > 0 ? (
        <section className={`${cardClass} flex flex-col gap-2`}>
          <h2 className="font-semibold">Getting started</h2>
          <ol className="flex flex-col gap-1 text-sm">
            {setup.map((step) => (
              <li key={step.label} className={step.done ? "line-through opacity-50" : ""}>
                {step.done || !step.who ? step.label : <Link href={step.href} className="underline">{step.label}</Link>}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

{s.openCredits > 0 ? (
        <Link href={`${base}/credits`} className="rounded-lg bg-amber-500/15 p-3 text-sm underline">
          {s.openCredits} credit{s.openCredits === 1 ? "" : "s"} to request from suppliers.
        </Link>
      ) : null}

      <ul className="grid grid-cols-2 gap-3">
        {tiles.map((t) => (
          <li key={t.href}>
            <Link href={t.href} className={`${cardClass} flex h-full flex-col gap-1 hover:bg-black/5 dark:hover:bg-white/10`}>
              <span className="text-lg font-semibold">{t.title}</span>
              <span className="text-sm opacity-70">{t.detail}</span>
            </Link>
          </li>
        ))}
      </ul>
    </SiteShell>
  );
});
