import Link from "next/link";
import { Suspense } from "react";
import { Notice, cardClass, inputClass, secondaryButtonClass } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { ROLES, asServer, asUser, listAdminCompanies, listSiteRoles, listWaitingPeople, settleAccess, type Role } from "@/lib/db";
import { isGroupAdmin } from "@/lib/settings";
import { grantRoleAction, renameCompanyAction, revokeRoleAction, waitingPersonAction } from "./actions";

// Settings for the whole company, kept apart from each location's own settings (Manage, inside a location).
export const metadata = { title: "Company settings · Urbantory" };

export default function CompanySettingsPage({ searchParams }: PageProps<"/corp/settings">) {
  return (
    <Suspense fallback={null}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

const h2 = "text-xs font-semibold uppercase tracking-wider text-muted";
const ROLE_HELP: Record<Role, string> = {
  counter: "counts stock",
  receiver: "checks in deliveries",
  buyer: "orders, invoices, catalog",
  manager: "approves, sees the change log",
  admin: "everything, plus people and site settings",
};

async function Content({ searchParams }: Pick<PageProps<"/corp/settings">, "searchParams">) {
  const user = await requireUser();
  await asServer((q) => settleAccess(q, user));
  const { companies, waiting, roles, groupAdmin } = await asUser(user.id, async (q) => {
    const companies = await listAdminCompanies(q);
    const first = companies[0]?.locations[0]?.id;
    const roles = [];
    for (const l of companies.flatMap((c) => c.locations)) {
      for (const r of await listSiteRoles(q, l.id)) roles.push({ ...r, who: r.email ?? `Account ${r.userId?.slice(0, 8)}`, locationId: l.id, locationName: l.name });
    }
    roles.sort((a, b) => a.who.localeCompare(b.who)); // one person's roles together, across locations
    return { companies, roles, waiting: first ? await listWaitingPeople(q, first) : [], groupAdmin: await isGroupAdmin(q) };
  });
  const locations = companies.flatMap((c) => c.locations);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 md:p-6">
      <Link href="/corp" className="self-start text-sm font-medium text-muted hover:text-foreground">
        ← All locations
      </Link>
      <h1 className="text-xl font-bold tracking-tight md:text-2xl">Company settings</h1>
      <Notice query={await searchParams} />
      {companies.length === 0 ? (
        <p className="text-sm">Only an admin of a location can see and change company settings.</p>
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <h2 className={h2}>People</h2>
            <div className="sheet-wrap">
              <table className="sheet min-w-[44rem]">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Location</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th className="w-24" />
                  </tr>
                </thead>
                <tbody>
                  {roles.map((r, i) => {
                    const first = roles[i - 1]?.who !== r.who;
                    return (
                      <tr key={r.id}>
                        <td className="text break-all font-medium">
                          {first ? r.who : ""}
                          {first && r.who === user.email ? <span className="font-normal text-muted"> (you)</span> : null}
                        </td>
                        <td className="text">{r.locationName}</td>
                        <td className="text">
                          <span className="capitalize">{r.role}</span>
                          <span className="text-muted"> · {ROLE_HELP[r.role]}</span>
                        </td>
                        <td className="text whitespace-nowrap text-muted">{r.pending ? "Waiting for first sign-in" : "Active"}</td>
                        <td className="text">
                          <form action={revokeRoleAction}>
                            <input type="hidden" name="locationId" value={r.locationId} />
                            <input type="hidden" name="roleRowId" value={r.id} />
                            <button type="submit" aria-label={`Remove ${r.who} as ${r.role} at ${r.locationName}`} className="text-red-700 underline dark:text-red-400">
                              Remove
                            </button>
                          </form>
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="new">
                    <td>
                      <input form="role-new" name="email" type="email" inputMode="email" autoComplete="off" required placeholder="Add someone: their email" aria-label="Their email" />
                    </td>
                    <td>
                      <select form="role-new" name="locationId" required defaultValue={locations[0]?.id} aria-label="Location">
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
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
                        <button type="submit" className={`${secondaryButtonClass} !py-1.5`}>
                          Give role
                        </button>
                      </form>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-xs opacity-70">
              Use the email they sign in with. If they haven&apos;t signed in yet, the role starts the first time they do. Roles are per location: add a person once for each location
              they work at.
            </p>
          </section>

          <section className="flex flex-col gap-3">
            <h2 className={h2}>New people · {waiting.length}</h2>
            {waiting.length === 0 ? (
              <p className="text-sm text-muted">Nobody is waiting. When someone signs in for the first time and has no access yet, they appear here.</p>
            ) : (
              <div className="sheet-wrap">
                <table className="sheet min-w-[40rem]">
                  <thead>
                    <tr>
                      <th>Person</th>
                      <th>Signed in</th>
                      <th>Location</th>
                      <th>Role</th>
                      <th className="w-40" />
                    </tr>
                  </thead>
                  <tbody>
                    {waiting.map((w) => (
                      <tr key={w.userId}>
                        <td className="text break-all font-medium">{w.email}</td>
                        <td className="text whitespace-nowrap text-muted">{new Date(w.lastSeen).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
                        <td>
                          <select form={`wait-${w.userId}`} name="locationId" defaultValue={locations[0]?.id} aria-label={`Location for ${w.email}`}>
                            {locations.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.name}
                              </option>
                            ))}
                          </select>
                        </td>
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
            )}
            <p className="text-xs opacity-70">
              People who signed in with a confirmed email and have no access anywhere yet. Add gives the role at that location straight away; more roles or locations can be added
              afterwards under People above. Hide removes a stranger from the list.
            </p>
          </section>

          <section className="flex flex-col gap-3">
            <h2 className={h2}>Company</h2>
            {companies.map((c) => (
              <form key={c.id} action={renameCompanyAction} className={`${cardClass} flex flex-col gap-3`}>
                <input type="hidden" name="entityId" value={c.id} />
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Company name (legal entity)
                  <input name="name" required maxLength={120} defaultValue={c.name} className={inputClass} />
                </label>
                <p className="text-sm text-muted">
                  Locations:{" "}
                  {c.locations.map((l, i) => (
                    <span key={l.id}>
                      {i > 0 ? ", " : ""}
                      <Link href={`/sites/${l.id}/manage`} className="underline">
                        {l.name}
                      </Link>
                    </span>
                  ))}
                  . Each location&apos;s own settings (approvals, invoice posting, targets, count day) are under Manage inside that location.
                </p>
                <button type="submit" className={`${secondaryButtonClass} self-start`}>
                  Save company name
                </button>
              </form>
            ))}
          </section>

          {groupAdmin ? (
            <section className="flex flex-col gap-3">
              <h2 className={h2}>Connections</h2>
              <Link href="/corp/connections" className={`${secondaryButtonClass} self-start`}>
                API keys and scheduled jobs
              </Link>
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}
