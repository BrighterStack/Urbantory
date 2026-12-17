import Link from "next/link";
import { Icon, Mark } from "@/components/icons";
import { SupportMenuItem } from "@/components/support-chat";
import { DemoBanner, money } from "@/components/ui";
import type { CurrentUser } from "@/lib/auth/session";
import type { CorpView as Corp } from "@/lib/corp";
import { ALERT_TITLE, INVOICE_STATUS_LABEL, type InvoiceStatus } from "@/lib/invoices/data";
import { alertSubject, describeAlert } from "@/lib/alert-text";

// The corp view: the whole group on one screen. Location views are one tap away.

const card = "rounded-2xl border border-line bg-surface shadow-sm";
const pct = (n: number | null) => (n == null ? "—" : `${n}%`);

function Total({ label, value, tone }: { label: string; value: string; tone?: "bad" | "warn" }) {
  const color = tone === "bad" ? "text-red-600 dark:text-red-400" : tone === "warn" ? "text-amber-700 dark:text-amber-400" : "";
  return (
    <li className={`${card} flex flex-col gap-1 p-4`}>
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</span>
      <span className={`text-3xl font-bold tracking-tight ${color}`}>{value}</span>
    </li>
  );
}

function Place({ name, brand }: { name: string; brand: "bun" | "bao" }) {
  return (
    <span data-scheme={brand} className="inline-flex shrink-0 items-center rounded-full bg-brand px-2 py-0.5 text-[11px] font-semibold text-brand-ink">
      {name}
    </span>
  );
}

function Section({ title, count, empty, children }: { title: string; count: number; empty: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
        {title} · {count}
      </h2>
      {count === 0 ? <p className="rounded-2xl border border-dashed border-line p-4 text-center text-sm text-muted">{empty}</p> : <ul className={`${card} flex flex-col divide-y divide-line`}>{children}</ul>}
    </section>
  );
}

export function CorpView({ user, corp }: { user: CurrentUser; corp: Corp }) {
  const t = corp.totals;
  const entities = [...new Set(corp.sites.map((s) => s.entityName))];
  const row = "flex items-center gap-3 px-4 py-3 hover:bg-black/5 dark:hover:bg-white/10";

  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-30 bg-[#0a0a0a] text-[#fefaf3] shadow-sm">
        <div className="mx-auto flex h-14 w-full max-w-5xl items-center gap-3 px-4">
          <Mark className="h-8 w-8" />
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="text-[11px] font-medium uppercase tracking-wide text-bun">Urbantory</span>
            <span className="truncate text-base font-semibold">Corp view{corp.demo ? " · Demo" : ""}</span>
          </span>
          <details className="relative">
            <summary className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 px-3 py-2 text-sm font-medium hover:bg-white/10">
              <Icon name="pin" className="h-4 w-4" />
              Go to a location
              <Icon name="chevron" className="h-4 w-4" />
            </summary>
            <div className="absolute right-0 top-full z-40 mt-2 flex max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] flex-col overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 text-foreground shadow-xl">
              {corp.sites.map((s) => (
                <Link key={s.locationId} href={`/sites/${s.locationId}`} className="flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 dark:hover:bg-white/10">
                  <span data-scheme={s.brand} className="h-3 w-3 shrink-0 rounded-full bg-brand" />
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                </Link>
              ))}
              <div className="my-1 border-t border-line" />
              {!corp.demo ? (
                <Link href="/corp/settings" className="flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 dark:hover:bg-white/10">
                  <Icon name="manage" className="h-5 w-5 text-muted" />
                  <span className="flex flex-col leading-tight">
                    Company settings
                    <span className="text-xs text-muted">People, roles and company name</span>
                  </span>
                </Link>
              ) : null}
              {!corp.demo ? (
                <Link href="/corp/connections" className="flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 dark:hover:bg-white/10">
                  <Icon name="manage" className="h-5 w-5 text-muted" />
                  <span className="flex flex-col leading-tight">
                    Connections
                    <span className="text-xs text-muted">API keys and scheduled jobs</span>
                  </span>
                </Link>
              ) : null}
              <Link href={corp.demo ? "/" : "/demo"} className="flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 dark:hover:bg-white/10">
                <Icon name="grid" className="h-5 w-5 text-muted" />
                {corp.demo ? "Leave demo mode" : "Demo mode"}
              </Link>
              <span className="truncate px-3 py-1 text-xs text-muted">{user.email ?? "Signed in"}</span>
              <SupportMenuItem />
              <form action="/api/auth/logout" method="post">
                <button type="submit" className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-black/5 dark:hover:bg-white/10">
                  <Icon name="signout" className="h-5 w-5 text-muted" />
                  Sign out
                </button>
              </form>
            </div>
          </details>
        </div>
      </header>

      {corp.demo ? <DemoBanner /> : null}
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 pb-12 pt-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold tracking-tight lg:text-3xl">All locations</h1>
          <p className="text-sm text-muted">
            {corp.sites.length} location{corp.sites.length === 1 ? "" : "s"} across {entities.length} compan{entities.length === 1 ? "y" : "ies"} · today
          </p>
        </div>

        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Total label="Open alerts" value={String(t.openAlerts)} tone={t.openAlerts ? "bad" : undefined} />
          <Total label="Invoices waiting" value={String(t.invoicesWaiting)} tone={t.invoicesWaiting ? "warn" : undefined} />
          <Total label="Items below par" value={String(t.belowPar)} tone={t.belowPar ? "warn" : undefined} />
          <Total label="Late deliveries" value={String(t.deliveriesLate)} tone={t.deliveriesLate ? "bad" : undefined} />
          <Total label="Average margin" value={pct(t.marginPct)} />
        </ul>

        <section className="flex flex-col gap-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">Locations side by side</h2>
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-muted">
                  <th className="px-4 py-3 font-semibold">Location</th>
                  <th className="px-3 py-3 text-right font-semibold">Counted</th>
                  <th className="px-3 py-3 text-right font-semibold">Below par</th>
                  <th className="px-3 py-3 text-right font-semibold">Deliveries</th>
                  <th className="px-3 py-3 text-right font-semibold">Invoices</th>
                  <th className="px-3 py-3 text-right font-semibold">Alerts</th>
                  <th className="px-3 py-3 text-right font-semibold">Margin</th>
                  <th className="px-4 py-3 text-right font-semibold">Below target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {corp.sites.map((s) => (
                  <tr key={s.locationId} className="hover:bg-black/5 dark:hover:bg-white/10">
                    <td className="px-4 py-3">
                      <Link href={`/sites/${s.locationId}`} className="flex items-center gap-3">
                        <span data-scheme={s.brand} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-brand-ink">
                          <Icon name="pin" className="h-4 w-4" />
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate font-semibold">{s.name}</span>
                          <span className="truncate text-xs text-muted">{s.entityName}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{s.areas ? `${s.areasCountedToday}/${s.areas}` : "—"}</td>
                    <td className={`px-3 py-3 text-right tabular-nums ${s.belowPar ? "font-semibold text-amber-700 dark:text-amber-400" : ""}`}>{s.belowPar}</td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {s.deliveriesExpected}
                      {s.deliveriesLate ? <span className="font-semibold text-red-600 dark:text-red-400"> · {s.deliveriesLate} late</span> : null}
                    </td>
                    <td className={`px-3 py-3 text-right tabular-nums ${s.invoicesWaiting ? "font-semibold text-amber-700 dark:text-amber-400" : ""}`}>{s.invoicesWaiting}</td>
                    <td className={`px-3 py-3 text-right tabular-nums ${s.openAlerts ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>{s.openAlerts}</td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {s.money ? pct(s.money.marginPct) : "—"}
                    </td>
                    <td className={`px-4 py-3 text-right tabular-nums ${s.money?.below ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>{s.money ? s.money.below : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">
            Margin is the average across dishes of menu price less plate cost, as a share of the price. Below target counts dishes under their target margin. — means no dish has a
            price and a full cost yet, or you don&apos;t buy or manage there.
          </p>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <Section title="Open alerts" count={corp.alerts.length} empty="No open alerts anywhere.">
            {corp.alerts.map((a) => (
              <li key={a.id}>
                <Link href={`/sites/${a.locationId}/alerts`} className={row}>
                  <Icon name="alerts" className="h-5 w-5 text-red-600 dark:text-red-400" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">
                      {ALERT_TITLE[a.type] ?? a.type}
                      {alertSubject(a) ? <span className="font-normal text-muted"> · {alertSubject(a)}</span> : null}
                    </span>
                    {describeAlert(a) ? <span className="text-xs text-muted">{describeAlert(a)}</span> : null}
                  </span>
                  <Place name={a.locationName} brand={a.brand} />
                  <span className="shrink-0 text-xs text-muted">{a.createdAt}</span>
                </Link>
              </li>
            ))}
          </Section>
          <div className="flex flex-col gap-6">
            <Section title="Invoices waiting" count={corp.invoices.length} empty="No invoices waiting anywhere.">
              {corp.invoices.map((i) => (
                <li key={i.id}>
                  <Link href={`/sites/${i.locationId}/invoices/${i.id}`} className={row}>
                    <Icon name="invoices" className="h-5 w-5 text-muted" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">
                        {i.supplierName ?? "Unknown supplier"}
                        {i.invoiceNumber ? ` · ${i.invoiceNumber}` : ""}
                      </span>
                      <span className="text-xs text-muted">
                        {INVOICE_STATUS_LABEL[i.status as InvoiceStatus] ?? i.status} · {money(i.total)}
                      </span>
                    </span>
                    <Place name={i.locationName} brand={i.brand} />
                  </Link>
                </li>
              ))}
            </Section>
            <Section title="Orders waiting for approval" count={corp.orders.length} empty="No orders waiting for approval.">
              {corp.orders.map((o) => (
                <li key={o.id}>
                  <Link href={`/sites/${o.locationId}/orders/${o.id}`} className={row}>
                    <Icon name="orders" className="h-5 w-5 text-muted" />
                    <span className="min-w-0 flex-1 truncate font-medium">{o.supplierName}</span>
                    <Place name={o.locationName} brand={o.brand} />
                    <span className="shrink-0 text-xs text-muted">{o.createdAt}</span>
                  </Link>
                </li>
              ))}
            </Section>
          </div>
        </div>
      </main>
    </div>
  );
}
