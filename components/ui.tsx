import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { can, type SiteInfo } from "@/lib/db";
import { Icon } from "./icons";
import { BottomTabs, SideNav, TopBar, type NavLink } from "./nav";

// Shared look for every screen. Mobile-first: big touch targets, one column.

export const inputClass =
  "w-full rounded-xl border border-line bg-surface px-3 py-3 text-base outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20";
export const smallInputClass =
  "w-full rounded-lg border border-line bg-surface px-2 py-2 text-base outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20";
export const cardClass = "rounded-2xl border border-line bg-surface p-4 shadow-sm";
export const buttonClass =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-4 py-3 text-base font-semibold text-brand-ink shadow-sm transition hover:brightness-110 active:scale-[.99] disabled:opacity-60";
export const secondaryButtonClass =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-medium transition hover:bg-black/5 dark:hover:bg-white/10";

/** Wraps a page so its per-person content loads inside Suspense (required because every page reads the session). */
export function sitePage<P extends object>(Content: (props: P) => Promise<ReactNode>) {
  return function Page(props: P) {
    return (
      <Suspense fallback={null}>
        <Content {...props} />
      </Suspense>
    );
  };
}

export type Query = Record<string, string | string[] | undefined>;

export function Notice({ query }: { query: Query }) {
  const ok = typeof query.ok === "string" ? query.ok.slice(0, 300) : null;
  const error = typeof query.error === "string" ? query.error.slice(0, 300) : null;
  return (
    <>
      {ok ? (
        <p role="status" className="rounded-xl border border-green-600/20 bg-green-600/10 p-3 text-sm font-medium text-green-800 dark:text-green-300">
          {ok}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-xl border border-red-600/20 bg-red-600/10 p-3 text-sm font-medium text-red-700 dark:text-red-300">
          {error}
        </p>
      ) : null}
    </>
  );
}

/** Shown on every demo screen, so nobody mistakes made-up numbers for real ones. */
export function DemoBanner() {
  return (
    <div className="flex items-center justify-center gap-3 bg-bun px-4 py-1.5 text-center text-xs font-semibold text-black">
      <span>Demo mode · everything here is made up</span>
      <Link href="/" className="underline">
        Leave demo
      </Link>
    </div>
  );
}

export function SiteShell({
  site,
  title,
  query,
  back,
  children,
}: {
  site: SiteInfo;
  title: string;
  query?: Query;
  back?: { href: string; label: string };
  children: ReactNode;
}) {
  const base = `/sites/${site.locationId}`;
  const all: (NavLink & { show: boolean })[] = [
    { href: base, label: "Home", icon: "home", group: "", show: true },
    { href: `${base}/count`, label: "Count", icon: "count", group: "Daily", show: can(site, "counter", "manager", "admin") },
    { href: `${base}/orders`, label: "Orders", icon: "orders", group: "Daily", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/receive`, label: "Receive", icon: "receive", group: "Daily", show: can(site, "receiver", "buyer", "manager", "admin") },
    { href: `${base}/waste`, label: "Waste", icon: "items", group: "Daily", show: true },
    { href: `${base}/alerts`, label: "Alerts", icon: "alerts", group: "Daily", show: true, badge: site.openAlerts || undefined },
    { href: `${base}/invoices`, label: "Invoices", icon: "invoices", group: "Money", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/credits`, label: "Credits", icon: "credits", group: "Money", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/food-cost`, label: "Food cost", icon: "foodcost", group: "Money", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/recipes`, label: "Recipes", icon: "recipes", group: "Money", show: true },
    { href: `${base}/items`, label: "Items", icon: "items", group: "Catalog", show: true },
    { href: `${base}/suppliers`, label: "Suppliers", icon: "suppliers", group: "Catalog", show: true },
    { href: `${base}/areas`, label: "Areas", icon: "areas", group: "Catalog", show: true },
    { href: `${base}/manage`, label: "Manage", icon: "manage", group: "Site", show: site.isAdmin },
  ];
  const links: NavLink[] = all.filter((l) => l.show).map((l) => ({ href: l.href, label: l.label, icon: l.icon, group: l.group, badge: l.badge }));
  // The phone's tab bar: Home plus this person's first three daily jobs.
  const tabs = [base, ...links.filter((l) => l.group === "Daily" || l.group === "Money").slice(0, 3).map((l) => l.href)];

  return (
    <div data-scheme={site.brand} className="flex flex-1 flex-col">
      <TopBar site={{ id: site.locationId, name: site.name }} sites={site.sites} alerts={site.openAlerts} alertsHref={`${base}/alerts`} demo={site.isDemo} />
      {site.isDemo ? <DemoBanner /> : null}
      <div className="mx-auto flex w-full max-w-6xl flex-1">
        <SideNav base={base} links={links} />
        <main className="flex min-w-0 flex-1 flex-col px-4 pb-28 pt-5 lg:px-10 lg:pb-12 lg:pt-8">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
            <header className="flex flex-col gap-1">
              {back ? (
                <Link href={back.href} className="inline-flex items-center gap-1 self-start text-sm font-medium text-muted hover:text-foreground">
                  <Icon name="right" className="h-4 w-4 rotate-180" />
                  {back.label}
                </Link>
              ) : null}
              <h1 className="text-2xl font-bold tracking-tight lg:text-3xl">{title}</h1>
            </header>
            {query ? <Notice query={query} /> : null}
            {children}
          </div>
        </main>
      </div>
      <BottomTabs base={base} links={links} tabs={tabs} />
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      {children}
      {hint ? <span className="text-xs font-normal text-muted">{hint}</span> : null}
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl border border-dashed border-line p-6 text-center text-sm text-muted">{children}</p>;
}

export function money(n: number | null | undefined): string {
  return n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** 12 -> "12", 12.5 -> "12.5", 12.3333 -> "12.33" */
export function qty(n: number | null | undefined): string {
  if (n == null) return "—";
  return String(Math.round(n * 100) / 100);
}
