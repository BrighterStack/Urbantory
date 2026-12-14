import Link from "next/link";
import { Suspense } from "react";
import { Notice, cardClass, inputClass, secondaryButtonClass } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { ROLES, asUser, listAdminCompanies, listWaitingPeople, type Role } from "@/lib/db";
import { isGroupAdmin } from "@/lib/settings";
import { renameCompanyAction, waitingPersonAction } from "./actions";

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
  const { companies, waiting, groupAdmin } = await asUser(user.id, async (q) => {
    const companies = await listAdminCompanies(q);
    const first = companies[0]?.locations[0]?.id;
    return { companies, waiting: first ? await listWaitingPeople(q, first) : [], groupAdmin: await isGroupAdmin(q) };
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
              afterwards under Manage in each location. Hide removes a stranger from the list.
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
                  . Each location&apos;s own settings (approvals, invoice posting, targets, count day, people) are under Manage inside that location.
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
