import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { can, type SiteInfo } from "@/lib/db";

// Shared look for every screen. Mobile-first: big touch targets, one column.

export const inputClass =
  "w-full rounded-lg border border-black/20 bg-transparent px-3 py-3 text-base outline-none focus:border-black/60 dark:border-white/20 dark:focus:border-white/60";
export const smallInputClass =
  "w-full rounded-lg border border-black/20 bg-transparent px-2 py-2 text-base outline-none focus:border-black/60 dark:border-white/20 dark:focus:border-white/60";
export const cardClass = "rounded-lg border border-black/10 p-4 dark:border-white/15";
export const buttonClass =
  "inline-flex items-center justify-center rounded-lg bg-foreground px-4 py-3 text-base font-semibold text-background disabled:opacity-60";
export const secondaryButtonClass =
  "inline-flex items-center justify-center rounded-lg border border-black/20 px-3 py-2 text-sm dark:border-white/20";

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
        <p role="status" className="rounded-lg bg-green-600/10 p-3 text-sm text-green-800 dark:text-green-300">
          {ok}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg bg-red-600/10 p-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      ) : null}
    </>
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
  const links = [
    { href: base, label: "Home", show: true },
    { href: `${base}/count`, label: "Count", show: can(site, "counter", "manager", "admin") },
    { href: `${base}/orders`, label: "Orders", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/receive`, label: "Receive", show: can(site, "receiver", "buyer", "manager", "admin") },
    { href: `${base}/invoices`, label: "Invoices", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/food-cost`, label: "Food cost", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/recipes`, label: "Recipes", show: true },
    { href: `${base}/credits`, label: "Credits", show: can(site, "buyer", "manager", "admin") },
    { href: `${base}/alerts`, label: "Alerts", show: true },
    { href: `${base}/items`, label: "Items", show: true },
    { href: `${base}/suppliers`, label: "Suppliers", show: true },
    { href: `${base}/areas`, label: "Areas", show: true },
    { href: `${base}/manage`, label: "Manage", show: site.isAdmin },
  ].filter((l) => l.show);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5 p-4 pb-16">
      <nav aria-label="Site" className="-mx-4 flex gap-1 overflow-x-auto border-b border-black/10 px-4 pb-2 text-sm dark:border-white/15">
        {links.map((l) => (
          <Link key={l.href} href={l.href} className="whitespace-nowrap rounded-md px-3 py-2 hover:bg-black/5 dark:hover:bg-white/10">
            {l.label}
          </Link>
        ))}
      </nav>
      <header className="flex flex-col gap-1">
        {back ? (
          <Link href={back.href} className="text-sm underline opacity-70">
            ← {back.label}
          </Link>
        ) : (
          <span className="text-sm opacity-70">{site.name}</span>
        )}
        <h1 className="text-2xl font-semibold">{title}</h1>
      </header>
      {query ? <Notice query={query} /> : null}
      {children}
    </main>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      {children}
      {hint ? <span className="text-xs font-normal opacity-70">{hint}</span> : null}
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-black/20 p-4 text-sm opacity-80 dark:border-white/20">{children}</p>;
}

export function money(n: number | null | undefined): string {
  return n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** 12 -> "12", 12.5 -> "12.5", 12.3333 -> "12.33" */
export function qty(n: number | null | undefined): string {
  if (n == null) return "—";
  return String(Math.round(n * 100) / 100);
}
