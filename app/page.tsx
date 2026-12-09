import { Suspense } from "react";
import { asUser, listRoles, type RoleAtLocation } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";

async function loadRoles(userId: string): Promise<RoleAtLocation[] | null> {
  try {
    return await asUser(userId, listRoles);
  } catch (err) {
    console.error("Could not load roles", err instanceof Error ? err.message : err);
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

async function HomeContent() {
  const user = await requireUser();
  const roles = await loadRoles(user.id);

  const bySite = new Map<string, string[]>();
  for (const r of roles ?? []) {
    bySite.set(r.locationName, [...(bySite.get(r.locationName) ?? []), r.role]);
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 p-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Inventory &amp; Purchasing</h1>
          <p className="text-sm opacity-70">{user.email ?? "Signed in"}</p>
        </div>
        <form action="/api/auth/logout" method="post">
          <button type="submit" className="rounded-lg border border-black/20 px-3 py-2 text-sm dark:border-white/20">
            Sign out
          </button>
        </form>
      </header>

      {roles === null ? (
        <p role="alert" className="text-sm">
          We couldn&apos;t check your access just now. Please try again in a moment.
        </p>
      ) : bySite.size === 0 ? (
        <p className="text-sm">
          You&apos;re signed in, but you don&apos;t have access to any site yet. Ask your manager to add you.
        </p>
      ) : (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium opacity-70">Your sites</h2>
          <ul className="flex flex-col gap-2">
            {[...bySite].map(([site, siteRoles]) => (
              <li key={site} className="rounded-lg border border-black/10 p-3 dark:border-white/15">
                <div className="font-medium">{site}</div>
                <div className="text-sm capitalize opacity-70">{siteRoles.join(", ")}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
