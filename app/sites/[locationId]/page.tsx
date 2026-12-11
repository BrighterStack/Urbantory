import Link from "next/link";
import { Icon, type IconName } from "@/components/icons";
import { SiteShell, cardClass, sitePage } from "@/components/ui";
import { getSiteSummary } from "@/lib/data";
import { can } from "@/lib/db";
import { raiseDueAlerts } from "@/lib/invoices/data";
import { loadSite } from "@/lib/site";

type Tone = "good" | "warn" | "bad" | undefined;
const TONE: Record<string, string> = {
  good: "text-brand-text",
  warn: "text-amber-700 dark:text-amber-400",
  bad: "text-red-600 dark:text-red-400",
};

export default sitePage(async function SiteHome({ params, searchParams }: PageProps<"/sites/[locationId]">) {
  const { locationId } = await params;
  const { site, data: s } = await loadSite(locationId, async (q) => {
    await raiseDueAlerts(q, locationId);
    return getSiteSummary(q, locationId);
  });
  const base = `/sites/${site.locationId}`;
  const canEditCatalog = can(site, "buyer", "manager", "admin");
  const buys = can(site, "buyer", "manager", "admin");

  const setup = [
    { done: s.areas > 0, label: "Add your storage areas", href: `${base}/areas`, who: can(site, "manager", "admin") },
    { done: s.suppliers > 0, label: "Add your suppliers", href: `${base}/suppliers`, who: canEditCatalog },
    { done: s.items > 0, label: "Add your items", href: `${base}/items`, who: canEditCatalog },
  ];
  const setupLeft = setup.filter((step) => !step.done);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  // Today's numbers, biggest first. Each one opens the screen that deals with it.
  type Number = { show: boolean; href: string; icon: IconName; label: string; value: string; detail: string; tone: Tone; bar?: number };
  const numbers: Number[] = [
    {
      show: can(site, "counter", "manager", "admin"),
      href: `${base}/count`,
      icon: "count",
      label: "Counted today",
      value: s.areas ? `${s.areasCountedToday} / ${s.areas}` : "—",
      detail: s.areas === 0 ? "No storage areas yet" : s.areasCountedToday >= s.areas ? "Every area is done" : `${plural(s.areas - s.areasCountedToday, "area", "areas")} left`,
      tone: s.areas > 0 && s.areasCountedToday >= s.areas ? "good" : undefined,
      bar: s.areas ? s.areasCountedToday / s.areas : undefined,
    },
    {
      show: buys,
      href: `${base}/orders`,
      icon: "orders",
      label: "Below par",
      value: String(s.belowPar),
      detail: s.ordersWaitingApproval ? `${plural(s.ordersWaitingApproval, "order", "orders")} waiting for approval` : s.belowPar ? "Ready to order" : "Nothing to order",
      tone: s.belowPar ? "warn" : undefined,
    },
    {
      show: can(site, "receiver", "buyer", "manager", "admin"),
      href: `${base}/receive`,
      icon: "receive",
      label: "Deliveries",
      value: String(s.deliveriesExpected),
      detail: s.deliveriesLate ? `${s.deliveriesLate} late` : s.deliveriesExpected ? "Check them in at the door" : "None on the way",
      tone: s.deliveriesLate ? "bad" : undefined,
    },
    {
      show: true,
      href: `${base}/alerts`,
      icon: "alerts",
      label: "Open alerts",
      value: String(site.openAlerts),
      detail: site.openAlerts ? "Shortages, price jumps, held invoices" : "All clear",
      tone: site.openAlerts ? "bad" : "good",
    },
  ];
  const today = numbers.filter((t) => t.show);

  const others: { show: boolean; href: string; icon: IconName; title: string; detail: string }[] = [
    { show: buys, href: `${base}/invoices`, icon: "invoices", title: "Invoices", detail: "Upload, check and post" },
    { show: buys, href: `${base}/credits`, icon: "credits", title: "Credits", detail: `${s.openCredits} to request` },
    { show: buys, href: `${base}/food-cost`, icon: "foodcost", title: "Margins", detail: "Margin per dish and what moved it" },
    { show: true, href: `${base}/recipes`, icon: "recipes", title: "Recipes", detail: "Plate cost per dish" },
    { show: true, href: `${base}/items`, icon: "items", title: "Items", detail: plural(s.items, "item", "items") },
    { show: true, href: `${base}/suppliers`, icon: "suppliers", title: "Suppliers", detail: plural(s.suppliers, "supplier", "suppliers") },
    { show: true, href: `${base}/areas`, icon: "areas", title: "Storage areas", detail: plural(s.areas, "area", "areas") },
    { show: site.isAdmin, href: `${base}/manage`, icon: "manage", title: "Manage", detail: "People and site settings" },
  ];
  const more = others.filter((t) => t.show);

  return (
    <SiteShell site={site} title="Today" query={await searchParams}>
      {setupLeft.length > 0 ? (
        <section className="flex flex-col gap-3 rounded-2xl border border-brand/30 bg-brand-soft p-4">
          <h2 className="font-semibold">Getting started · {setup.length - setupLeft.length} of {setup.length} done</h2>
          <ol className="flex flex-col gap-2 text-sm">
            {setup.map((step) => (
              <li key={step.label} className="flex items-center gap-2">
                <span className={`flex h-5 w-5 items-center justify-center rounded-full border ${step.done ? "border-brand bg-brand text-brand-ink" : "border-muted"}`}>
                  {step.done ? <Icon name="check" className="h-3 w-3" /> : null}
                </span>
                {step.done || !step.who ? (
                  <span className={step.done ? "text-muted line-through" : ""}>{step.label}</span>
                ) : (
                  <Link href={step.href} className="font-medium underline">
                    {step.label}
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {s.openCredits > 0 && buys ? (
        <Link href={`${base}/credits`} className="flex items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm font-medium">
          <Icon name="credits" className="h-5 w-5 text-amber-700 dark:text-amber-400" />
          <span className="flex-1">
            {plural(s.openCredits, "credit", "credits")} to request from suppliers
          </span>
          <Icon name="right" className="h-4 w-4 text-muted" />
        </Link>
      ) : null}

      <ul className="grid grid-cols-2 gap-3">
        {today.map((t) => (
          <li key={t.href}>
            <Link href={t.href} className={`${cardClass} flex h-full flex-col gap-2 transition hover:border-brand hover:shadow-md`}>
              <span className="flex items-center justify-between text-muted">
                <span className="text-xs font-semibold uppercase tracking-wide">{t.label}</span>
                <Icon name={t.icon} />
              </span>
              <span className={`text-3xl font-bold tracking-tight ${t.tone ? TONE[t.tone] : ""}`}>{t.value}</span>
              {t.bar !== undefined ? (
                <span className="h-1.5 overflow-hidden rounded-full bg-line">
                  <span className="block h-full rounded-full bg-brand" style={{ width: `${Math.min(100, Math.round(t.bar * 100))}%` }} />
                </span>
              ) : null}
              <span className="text-sm text-muted">{t.detail}</span>
            </Link>
          </li>
        ))}
      </ul>

      <section className="flex flex-col gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">Everything else</h2>
        <ul className={`${cardClass} flex flex-col divide-y divide-line !p-0`}>
          {more.map((t) => (
            <li key={t.href}>
              <Link href={t.href} className="flex items-center gap-3 px-4 py-3 hover:bg-black/5 dark:hover:bg-white/10">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
                  <Icon name={t.icon} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{t.title}</span>
                  <span className="truncate text-sm text-muted">{t.detail}</span>
                </span>
                <Icon name="right" className="h-4 w-4 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </SiteShell>
  );
});
