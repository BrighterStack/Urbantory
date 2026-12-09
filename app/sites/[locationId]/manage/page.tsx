import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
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

const inputClass =
  "w-full rounded-lg border border-black/20 bg-transparent px-3 py-3 text-base outline-none focus:border-black/60 dark:border-white/20 dark:focus:border-white/60";
const cardClass = "rounded-lg border border-black/10 p-4 dark:border-white/15";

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
  const ok = typeof query.ok === "string" ? query.ok.slice(0, 200) : null;
  const error = typeof query.error === "string" ? query.error.slice(0, 200) : null;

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
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <Link href={`/sites/${site.locationId}`} className="text-sm underline opacity-70">
          ← {site.name}
        </Link>
        <h1 className="text-2xl font-semibold">Manage</h1>
        <Link href={`/sites/${site.locationId}/manage/history`} className="text-sm underline">
          Change history: who changed what, and when
        </Link>
      </header>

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

      {!site.isAdmin ? (
        <p className="text-sm">Only an admin can manage this site.</p>
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">People</h2>
            <ul className="flex flex-col gap-2">
              {[...people].map(([who, theirRoles]) => (
                <li key={who} className={cardClass}>
                  <div className="break-all font-medium">
                    {who}
                    {who === user.email ? <span className="font-normal opacity-60"> (you)</span> : null}
                  </div>
                  <ul className="mt-2 flex flex-col gap-2">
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
              <button type="submit" className="rounded-lg bg-foreground px-4 py-3 font-semibold text-background">
                Give role
              </button>
            </form>
          </section>

          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">Site settings</h2>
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
              <button type="submit" className="rounded-lg bg-foreground px-4 py-3 font-semibold text-background">
                Save names
              </button>
            </form>
            {settings ? (
              <form action={saveSettingsAction} className={`${cardClass} flex flex-col gap-3`}>
                <input type="hidden" name="locationId" value={site.locationId} />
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
                <button type="submit" className="rounded-lg bg-foreground px-4 py-3 font-semibold text-background">
                  Save settings
                </button>
              </form>
            ) : null}
          </section>
        </>
      )}
    </main>
  );
}
