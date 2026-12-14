import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Icon, Mark } from "@/components/icons";
import { listRoles } from "@/lib/db";
import { asServer, asUser, claimRoles, noteWaitingPerson } from "@/lib/db";
import { requireUser, type CurrentUser } from "@/lib/auth/session";

async function loadSiteIds(user: CurrentUser): Promise<string[] | null> {
  try {
    // Pick up any roles an admin gave this person by email before they signed in.
    await asServer((q) => claimRoles(q, user));
    const sites = [...new Set((await asUser(user.id, listRoles)).filter((r) => !r.isDemo).map((r) => r.locationId))];
    // No access yet: put them on the list admins see under People, so they can be added in one tap.
    if (sites.length === 0) await asServer((q) => noteWaitingPerson(q, user)).catch(() => {});
    return sites;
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

/** The front door: one location goes straight to it, several go to the corp view. */
async function HomeContent() {
  const user = await requireUser();
  const sites = await loadSiteIds(user);
  if (sites?.length === 1) redirect(`/sites/${sites[0]}`);
  if (sites && sites.length > 1) redirect("/corp");

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-6">
      <div className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-6 shadow-sm">
        <Mark className="h-12 w-12" />
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold tracking-tight">Urbantory</h1>
          <p className="text-sm text-muted">{user.email ?? "Signed in"}</p>
        </div>
        <p role={sites === null ? "alert" : undefined} className="text-sm">
          {sites === null
            ? "We couldn't check your access just now. Please try again in a moment."
            : "You're signed in, but you don't have access to any location yet. Your manager can now see you in their People list and add you. Then reload this page."}
        </p>
        <form action="/api/auth/logout" method="post">
          <button type="submit" className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/10">
            <Icon name="signout" className="h-4 w-4" />
            Sign out
          </button>
        </form>
      </div>
    </main>
  );
}
