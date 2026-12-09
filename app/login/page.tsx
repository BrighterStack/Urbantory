import { redirect } from "next/navigation";
import { Suspense } from "react";
import { readBunosAuthConfig, safeNextPath } from "@/lib/auth/rules";
import { getCurrentUser } from "@/lib/auth/session";
import { ForgetOfflineCounts } from "@/components/offline-counts";
import { Mark } from "@/components/icons";
import { LoginForm } from "./login-form";

// Who is signed in is different for every request, so the page body loads inside Suspense.
export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <Suspense fallback={null}>
      <LoginContent searchParams={searchParams} />
    </Suspense>
  );
}

async function LoginContent({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const params = await searchParams;
  const next = safeNextPath(Array.isArray(params.next) ? params.next[0] : params.next);

  if (await getCurrentUser()) redirect(next);

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-6">
      <ForgetOfflineCounts />
      <div className="flex flex-col gap-6 rounded-3xl border border-line bg-surface p-6 shadow-sm">
        <div className="flex flex-col items-start gap-3">
          <Mark className="h-12 w-12" />
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold tracking-tight">Urbantory</h1>
            <p className="text-sm text-muted">Inventory and purchasing. Sign in with your BUN OS account.</p>
          </div>
        </div>
        {readBunosAuthConfig() ? (
          <LoginForm next={next} googleFailed={params.error === "google"} />
        ) : (
          <p role="alert" className="text-sm text-muted">
            Sign-in is not set up yet.
          </p>
        )}
      </div>
      <p className="text-center text-xs text-muted">Urban Group</p>
    </main>
  );
}
