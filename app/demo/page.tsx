import Link from "next/link";
import { Suspense } from "react";
import { Mark } from "@/components/icons";
import { requireUser } from "@/lib/auth/session";
import { asUser, listRoles } from "@/lib/db";
import { openDemoAction } from "./actions";

export default function DemoPage({ searchParams }: PageProps<"/demo">) {
  return (
    <Suspense fallback={null}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: Pick<PageProps<"/demo">, "searchParams">) {
  const user = await requireUser();
  const failed = (await searchParams).error === "1";
  const roles = await asUser(user.id, listRoles);
  const isAdmin = roles.some((r) => !r.isDemo && r.role === "admin");
  const button = "inline-flex items-center justify-center rounded-xl px-4 py-3 text-base font-semibold";

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 p-6">
      <div className="flex flex-col gap-5 rounded-3xl border border-line bg-surface p-6 shadow-sm">
        <Mark className="h-12 w-12" />
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-bold tracking-tight">Demo mode</h1>
          <p className="text-sm text-muted">
            Two made-up locations, Demo Bun Kitchen and Demo Bao House, filled with made-up suppliers, items, counts, orders, a short delivery, invoices, recipes and two
            weeks of sales. Use it to show the app or to try things without touching anything real.
          </p>
          <p className="text-sm text-muted">Demo locations never appear in the real corp view, and your real locations never appear in the demo.</p>
        </div>
        {failed ? (
          <p role="alert" className="rounded-xl border border-red-600/20 bg-red-600/10 p-3 text-sm font-medium text-red-700 dark:text-red-300">
            The demo could not be opened. Please try again.
          </p>
        ) : null}
        <form action={openDemoAction} className="flex flex-col gap-2">
          <button type="submit" className={`${button} bg-brand text-brand-ink shadow-sm`}>
            Open the demo
          </button>
          <span className="text-center text-xs text-muted">The first time takes a little while as the demo is filled.</span>
        </form>
        {isAdmin ? (
          <form action={openDemoAction}>
            <input type="hidden" name="fresh" value="1" />
            <button type="submit" className={`${button} w-full border border-line text-sm`}>
              Start the demo over with fresh data
            </button>
          </form>
        ) : null}
        <Link href="/" className="text-center text-sm font-medium underline">
          Back to the real thing
        </Link>
      </div>
    </main>
  );
}
