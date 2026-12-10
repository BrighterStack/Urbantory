import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SiteShell, cardClass, inputClass, secondaryButtonClass } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { ROLES, asUser, getSite, getSiteSettings, listSiteRoles, type SiteRole } from "@/lib/db";
import { grantRoleAction, renameSiteAction, revokeRoleAction, saveSettingsAction } from "./actions";

const ROLE_HELP: Record<string, string> = {
  counter: "counts stock",
  receiver: "checks in deliveries",
  buyer: "orders, invoices, catalog",
  manager: "approves, locks counts, sees the change log",
  admin: "everything, plus people and site settings",
};


// Who is signed in is different for every request, so the page body loads inside Suspense.
export default function SitePage(props: PageProps<"/sites/[locationId]/manage">) {
  return (
    <Suspense fallback={null}>
      <SiteContent {...props} />
    </Suspense>
  );
}

async function SiteContent({ params, searchParams }: PageProps<"/sites/[locationId]/manage">) {
  const user = await requireUser();
  const { locationId } = await params;
  const query = await searchParams;

  const data = await asUser(user.id, async (q) => {
    const site = await getSite(q, locationId);
    if (!site) return null;
    return { site, roles: site.isAdmin ? await listSiteRoles(q, locationId) : [], settings: site.isAdmin ? await getSiteSettings(q, locationId) : null };
  });
  if (!data) notFound();
  const { site, roles, settings } = data;

  const people = new Map<string, SiteRole[]>();
  for (const r of roles) {
    const key = r.email ?? `Account ${r.userId?.slice(0, 8)}`;
    people.set(key, [...(people.get(key) ?? []), r]);
  }

  return (
    <SiteShell site={site} title="Manage" query={query}>
      {site.isAdmin ? (
        <Link href={`/sites/${site.locationId}/manage/history`} className={`${secondaryButtonClass} self-start`}>
          Change history: who changed what, and when
        </Link>
      ) : null}

      {!site.isAdmin ? (
        <p className="text-sm">Only an admin can manage this site.</p>
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">People</h2>
            <ul className="rows">
              {[...people].map(([who, theirRoles]) => (
                <li key={who} className={cardClass}>
                  <div className="break-all font-medium">
                    {who}
                    {who === user.email ? <span className="font-normal opacity-60"> (you)</span> : null}
                  </div>
                  <ul className="mt-2 rows">
                    {theirRoles.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-3 text-sm">
                        <span>
                          <span className="capitalize">{r.role}</span>
                          {r.pending ? <span className="opacity-60"> · waiting for first sign-in</span> : null}
                        </span>
                        <form action={revokeRoleAction}>
                          <input type="hidden" name="locationId" value={site.locationId} />
                          <input type="hidden" name="roleRowId" value={r.id} />
                          <button type="submit" className="rounded-md border border-black/20 px-3 py-1.5 dark:border-white/20">
                            Remove
                          </button>
                        </form>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>

            {site.isDemo ? (
              <p className="text-sm opacity-70">This is a demo location. Everyone who opens demo mode gets every role here, and people cannot be added or removed.</p>
            ) : (
            <form action={grantRoleAction} className={`${cardClass} flex flex-col gap-3`}>
              <h3 className="font-medium">Give someone a role</h3>
              <input type="hidden" name="locationId" value={site.locationId} />
              <label className="flex flex-col gap-1 text-sm font-medium">
                Their email
                <input name="email" type="email" inputMode="email" autoComplete="off" required className={inputClass} />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Role
                <select name="role" required defaultValue="counter" className={inputClass}>
                  {ROLES.map((role) => (
                    <option key={role} value={role}>
                      {role.charAt(0).toUpperCase() + role.slice(1)} — {ROLE_HELP[role]}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs opacity-70">
                Use the email they sign in with. If they haven&apos;t signed in yet, the role starts the first time they do.
              </p>
              <button type="submit" className="rounded-xl bg-brand px-4 py-3 font-semibold text-brand-ink shadow-sm">
                Give role
              </button>
            </form>
            )}
          </section>

          <section className="flex flex-col gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Site settings</h2>
            {!site.isDemo ? (
              <p className="text-sm">
                API keys (email, BUN OS) and scheduled jobs are for the whole group:{" "}
                <Link href="/corp/connections" className="font-medium underline">
                  open Connections
                </Link>
                .
              </p>
            ) : null}
            <form action={renameSiteAction} className={`${cardClass} flex flex-col gap-3`}>
              <input type="hidden" name="locationId" value={site.locationId} />
              <label className="flex flex-col gap-1 text-sm font-medium">
                Site name
                <input name="siteName" required maxLength={120} defaultValue={site.name} className={inputClass} />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Legal entity
                <input name="entityName" required maxLength={120} defaultValue={site.entityName} className={inputClass} />
              </label>
              <button type="submit" className="rounded-xl bg-brand px-4 py-3 font-semibold text-brand-ink shadow-sm">
                Save names
              </button>
            </form>
            {settings ? (
              <form action={saveSettingsAction} className={`${cardClass} flex flex-col gap-3`}>
                <input type="hidden" name="locationId" value={site.locationId} />
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Brand colors
                  <select name="brand" defaultValue={settings.brand} className={inputClass}>
                    <option value="bun">Bun: black and yellow</option>
                    <option value="bao">Bao: cream and red</option>
                  </select>
                  <span className="text-xs font-normal text-muted">This location&apos;s screens wear these colors, so it is clear which location you are in.</span>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Orders
                  <select name="orderApproval" defaultValue={settings.orderApproval} className={inputClass}>
                    <option value="none">Buyers send orders themselves</option>
                    <option value="manager">A manager approves each order first</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Invoices
                  <select name="invoicePosting" defaultValue={settings.invoicePosting} className={inputClass}>
                    <option value="auto_post_clean">Post by themselves when every check passes</option>
                    <option value="approve_all">A manager approves every invoice</option>
                    <option value="approve_above_amount">A manager approves invoices above an amount</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  That amount ($)
                  <input name="invoiceApprovalThreshold" type="number" inputMode="decimal" min="0" step="0.01" defaultValue={settings.invoiceApprovalThreshold ?? ""} className={inputClass} />
                  <span className="text-xs font-normal opacity-70">Only used with &quot;above an amount&quot;.</span>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Price alert (%)
                  <input name="priceJumpPct" type="number" inputMode="decimal" min="1" max="500" step="any" placeholder="10" defaultValue={settings.priceJumpPct ?? ""} className={inputClass} />
                  <span className="text-xs font-normal opacity-70">Flag an invoice price that moves more than this. An item can have its own.</span>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Chase a missing invoice after (days)
                  <input name="invoiceReminderDays" type="number" inputMode="numeric" min="1" max="30" step="1" required defaultValue={settings.invoiceReminderDays} className={inputClass} />
                  <span className="text-xs font-normal opacity-70">A delivery that was received but has no invoice after this many days raises an alert.</span>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Invoice inbox address
                  <input name="invoiceInboxEmail" type="email" maxLength={254} placeholder="bun-lakewood@invoices.example.com" defaultValue={settings.invoiceInboxEmail ?? ""} className={inputClass} />
                  <span className="text-xs font-normal opacity-70">
                    Suppliers email invoices here and they appear under Invoices, already read. Each site needs its own address. Leave empty until the mail service is connected.
                  </span>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Toast restaurant ID
                  <input name="toastRestaurantGuid" maxLength={36} spellCheck={false} autoComplete="off" placeholder="1a2b3c4d-0000-0000-0000-000000000000" defaultValue={settings.toastRestaurantGuid ?? ""} className={`${inputClass} font-mono`} />
                  <span className="text-xs font-normal opacity-70">
                    Toast&apos;s own ID for this restaurant (Toast calls it the restaurant GUID). With it, the menu and prices are pulled every hour and shown under Recipes.
                  </span>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Weekly full count
                  <select name="weeklyCountDay" defaultValue={settings.weeklyCountDay ?? ""} className={inputClass}>
                    <option value="">No weekly full count</option>
                    {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => (
                      <option key={d} value={i}>
                        Every {d}
                      </option>
                    ))}
                  </select>
                  <span className="text-xs font-normal opacity-70">On that day the Count screen asks for every area.</span>
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Count units
                  <input name="countUnits" required maxLength={600} defaultValue={(settings.countUnits ?? []).join(", ")} className={inputClass} />
                  <span className="text-xs font-normal opacity-70">
                    The units items can be counted in, separated by commas. People pick from this list on an item; they cannot type their own. Taking a unit off the list does not
                    change items that already use it.
                  </span>
                </label>
                <button type="submit" className="rounded-xl bg-brand px-4 py-3 font-semibold text-brand-ink shadow-sm">
                  Save settings
                </button>
              </form>
            ) : null}
          </section>
        </>
      )}
    </SiteShell>
  );
}
