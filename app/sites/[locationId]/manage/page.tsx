import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SiteShell, cardClass, inputClass, secondaryButtonClass } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { ROLES, asUser, getSite, getSiteSettings, listSiteRoles, listWaitingPeople, type SiteRole } from "@/lib/db";
import { priceCheckDefaultAction, grantRoleAction, renameSiteAction, revokeRoleAction, saveSettingsAction, waitingPersonAction } from "./actions";
import { PRICE_CHECK_CHOICES } from "@/lib/price-check";

const ROLE_HELP: Record<string, string> = {
  counter: "counts stock",
  receiver: "checks in deliveries",
  buyer: "orders, invoices, catalog",
  manager: "approves, sees the change log",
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
    return {
      site,
      roles: site.isAdmin ? await listSiteRoles(q, locationId) : [],
      settings: site.isAdmin ? await getSiteSettings(q, locationId) : null,
      waiting: site.isAdmin && !site.isDemo ? await listWaitingPeople(q, locationId) : [],
      priceCheckDays: ((await q.query(`select price_check_days::int as days from location where id = $1`, [locationId])).rows[0] as { days: number } | undefined)?.days ?? 0,
    };
  });
  if (!data) notFound();
  const { site, roles, settings, waiting, priceCheckDays } = data;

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
            <div className="sheet-wrap">
              <table className="sheet min-w-[34rem]">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th className="w-24" />
                  </tr>
                </thead>
                <tbody>
                  {[...people].flatMap(([who, theirRoles]) =>
                    theirRoles.map((r, i) => (
                      <tr key={r.id}>
                        <td className="text break-all font-medium">
                          {i === 0 ? who : ""}
                          {i === 0 && who === user.email ? <span className="font-normal text-muted"> (you)</span> : null}
                        </td>
                        <td className="text">
                          <span className="capitalize">{r.role}</span>
                          <span className="text-muted"> · {ROLE_HELP[r.role]}</span>
                        </td>
                        <td className="text whitespace-nowrap text-muted">{r.pending ? "Waiting for first sign-in" : "Active"}</td>
                        <td className="text">
                          {site.isDemo ? null : (
                            <form action={revokeRoleAction}>
                              <input type="hidden" name="locationId" value={site.locationId} />
                              <input type="hidden" name="roleRowId" value={r.id} />
                              <button type="submit" className="text-red-700 underline dark:text-red-400">
                                Remove
                              </button>
                            </form>
                          )}
                        </td>
                      </tr>
                    )),
                  )}
                  {site.isDemo ? null : (
                    <tr className="new">
                      <td>
                        <input form="role-new" name="email" type="email" inputMode="email" autoComplete="off" required placeholder="Give someone a role: their email" aria-label="Their email" />
                      </td>
                      <td>
                        <select form="role-new" name="role" required defaultValue="counter" aria-label="Role">
                          {ROLES.map((role) => (
                            <option key={role} value={role}>
                              {role.charAt(0).toUpperCase() + role.slice(1)} — {ROLE_HELP[role]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td />
                      <td className="text">
                        <form id="role-new" action={grantRoleAction}>
                          <input type="hidden" name="locationId" value={site.locationId} />
                          <button type="submit" className={`${secondaryButtonClass} !py-1.5`}>
                            Give role
                          </button>
                        </form>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="text-xs opacity-70">
              {site.isDemo
                ? "This is a demo location. Everyone who opens demo mode gets every role here, and people cannot be added or removed."
                : "Use the email they sign in with. If they haven't signed in yet, the role starts the first time they do."}
            </p>
          </section>

          {waiting.length > 0 ? (
            <section className="flex flex-col gap-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Signed in, waiting for access · {waiting.length}</h2>
              <div className="sheet-wrap">
                <table className="sheet min-w-[34rem]">
                  <thead>
                    <tr>
                      <th>Person</th>
                      <th>Signed in</th>
                      <th>Role to give</th>
                      <th className="w-40" />
                    </tr>
                  </thead>
                  <tbody>
                    {waiting.map((w) => (
                      <tr key={w.userId}>
                        <td className="text break-all font-medium">{w.email}</td>
                        <td className="text whitespace-nowrap text-muted">{new Date(w.lastSeen).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
                        <td>
                          <select form={`wait-${w.userId}`} name="role" defaultValue="counter" aria-label={`Role for ${w.email}`}>
                            {ROLES.map((role) => (
                              <option key={role} value={role}>
                                {role.charAt(0).toUpperCase() + role.slice(1)} — {ROLE_HELP[role]}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="text">
                          <form id={`wait-${w.userId}`} action={waitingPersonAction} className="flex items-center gap-3 whitespace-nowrap">
                            <input type="hidden" name="locationId" value={site.locationId} />
                            <input type="hidden" name="userId" value={w.userId} />
                            <button type="submit" className={`${secondaryButtonClass} !py-1.5`}>
                              Add
                            </button>
                            <button type="submit" name="hide" value="1" className="text-red-700 underline dark:text-red-400">
                              Hide
                            </button>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs opacity-70">
                People who signed in with a confirmed email and have no access anywhere yet. Add gives them the role at this location straight away. Hide removes a stranger from the list. To add someone to a different location, use{" "}
                <Link href="/corp/settings" className="underline">
                  Company settings
                </Link>
                .
              </p>
            </section>
          ) : null}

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
              <p className="text-sm text-muted">
                Company: <span className="font-medium text-foreground">{site.entityName}</span>
                {site.isDemo ? null : (
                  <>
                    {" · "}
                    <Link href="/corp/settings" className="underline">
                      change it in Company settings
                    </Link>
                  </>
                )}
              </p>
              <button type="submit" className="rounded-xl bg-brand px-4 py-3 font-semibold text-brand-ink shadow-sm">
                Save name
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
                  Target margin (%)
                  <input name="targetMarginPct" type="number" inputMode="decimal" min="1" max="99" step="any" placeholder="none" defaultValue={settings.targetMarginPct ?? ""} className={inputClass} />
                  <span className="text-xs font-normal opacity-70">
                    What a dish should keep after its plate cost, as a share of the menu price. Used to suggest prices and to alert when a dish falls below it. A dish can have its
                    own.
                  </span>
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
            {settings ? (
              <form action={priceCheckDefaultAction} className="flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
                <input type="hidden" name="locationId" value={site.locationId} />
                <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
                  Ask suppliers to confirm prices
                  <select name="days" defaultValue={priceCheckDays} className={inputClass}>
                    {PRICE_CHECK_CHOICES.map((c) => (
                      <option key={c.days} value={c.days}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <span className="text-xs font-normal opacity-70">
                    Each supplier gets a link where they press &quot;No changes&quot; or type new prices. &quot;Never&quot; means nothing is sent by itself; you can still send
                    one from a supplier&apos;s page. Choosing a rhythm starts the emails within a day. A supplier can have its own rhythm, set on its page.
                  </span>
                </label>
                <button type="submit" className="rounded-xl border border-line px-4 py-3 font-semibold">
                  Save
                </button>
              </form>
            ) : null}
          </section>
        </>
      )}
    </SiteShell>
  );
}
