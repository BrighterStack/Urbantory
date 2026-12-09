import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Icon, Mark } from "@/components/icons";
import { listSiteOverview, type SiteOverview } from "@/lib/data";
import { asServer, asUser, claimRoles } from "@/lib/db";
import { requireUser, type CurrentUser } from "@/lib/auth/session";

async function loadSites(user: CurrentUser): Promise<SiteOverview[] | null> {
  try {
    // Pick up any roles an admin gave this person by email before they signed in.
    await asServer((q) => claimRoles(q, user));
    return await asUser(user.id, listSiteOverview);
  } catch (err) {
    console.error("Could not load sites", err instanceof Error ? err.message : err);
    return null;
  }
}

// Who is signed in is different for every request, so the page body loads inside Suspense.
export default function Home() {
  return (
    <Suspense fallback={null}>
      <HomeContent />
    </Suspense>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "warn" | "bad" | "good" }) {
  const color = tone === "bad" ? "text-red-600 dark:text-red-400" : tone === "warn" ? "text-amber-700 dark:text-amber-400" : tone === "good" ? "text-brand-text" : "";
  return (
    <span className="flex flex-col">
      <span className={`text-lg font-bold leading-tight ${color}`}>{value}</span>
      <span className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</span>
    </span>
  );
}

async function HomeContent() {
  const user = await requireUser();
  const sites = await loadSites(user);
  // One location: go straight in. The overview is for people who look after several.
  if (sites?.length === 1) redirect(`/sites/${sites[0].locationId}`);

  const entities = [...new Set((sites ?? []).map((s) => s.entityName))];
  const needs = (s: SiteOverview) => s.openAlerts + s.deliveriesLate + s.ordersWaitingApproval;

  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-4xl items-center gap-3 px-4">
          <Mark className="h-8 w-8" />
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="font-semibold">Urbantory</span>
            <span className="truncate text-xs text-muted">{user.email ?? "Signed in"}</span>
          </span>
          <form action="/api/auth/logout" method="post">
            <button type="submit" className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/10">
              <Icon name="signout" className="h-4 w-4" />
              Sign out
            </button>
          </form>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-4 pb-12 pt-6">
        {sites === null ? (
          <p role="alert" className="rounded-2xl border border-line bg-surface p-6 text-sm">
            We couldn&apos;t check your access just now. Please try again in a moment.
          </p>
        ) : sites.length === 0 ? (
          <p className="rounded-2xl border border-line bg-surface p-6 text-sm">
            You&apos;re signed in, but you don&apos;t have access to any location yet. Ask your manager to add you.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-bold tracking-tight lg:text-3xl">All locations</h1>
              <p className="text-sm text-muted">
                {sites.length} locations · {sites.filter((s) => needs(s) > 0).length} need attention today
              </p>
            </div>
            {entities.map((entity) => (
              <section key={entity} className="flex flex-col gap-3">
                {entities.length > 1 ? <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">{entity}</h2> : null}
                <ul className="grid gap-3 sm:grid-cols-2">
                  {sites
                    .filter((s) => s.entityName === entity)
                    .map((s) => (
                      <li key={s.locationId}>
                        <Link href={`/sites/${s.locationId}`} data-scheme={s.brand} className="flex h-full flex-col gap-4 rounded-2xl border-t-4 !border-t-brand border border-line bg-surface p-4 shadow-sm transition hover:border-brand hover:shadow-md">
                          <span className="flex items-start gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-ink">
                              <Icon name="pin" />
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate text-lg font-semibold leading-tight">{s.name}</span>
                              <span className="text-xs capitalize text-muted">{s.roles.join(" · ")}</span>
                            </span>
                            {needs(s) > 0 ? (
                              <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:text-amber-300">Needs attention</span>
                            ) : (
                              <span className="rounded-full bg-brand-soft px-2.5 py-1 text-xs font-semibold text-brand-text">All clear</span>
                            )}
                          </span>
                          <span className="grid grid-cols-4 gap-2 border-t border-line pt-3">
                            <Stat label="Counted" value={s.areas ? `${s.areasCountedToday}/${s.areas}` : "—"} tone={s.areas && s.areasCountedToday >= s.areas ? "good" : undefined} />
                            <Stat label="Below par" value={String(s.belowPar)} tone={s.belowPar ? "warn" : undefined} />
                            <Stat label="Deliveries" value={String(s.deliveriesExpected)} tone={s.deliveriesLate ? "bad" : undefined} />
                            <Stat label="Alerts" value={String(s.openAlerts)} tone={s.openAlerts ? "bad" : undefined} />
                          </span>
                        </Link>
                      </li>
                    ))}
                </ul>
              </section>
            ))}
          </>
        )}
      </main>
    </div>
  );
}
