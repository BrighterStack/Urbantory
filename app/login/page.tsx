import { redirect } from "next/navigation";
import { Suspense } from "react";
import { readBunosAuthConfig, safeNextPath } from "@/lib/auth/rules";
import { getCurrentUser } from "@/lib/auth/session";
import { ForgetOfflineCounts } from "@/components/offline-counts";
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
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Inventory &amp; Purchasing</h1>
        <p className="text-sm opacity-70">Sign in with your BUN OS account.</p>
      </div>
      {readBunosAuthConfig() ? (
        <LoginForm next={next} />
      ) : (
        <p role="alert" className="text-sm opacity-80">
          Sign-in is not set up yet.
        </p>
      )}
    </main>
  );
}
