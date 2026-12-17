import Link from "next/link";
import { Mark } from "@/components/icons";

export const metadata = { title: "Page not found · Urbantory" };

/** Any address that leads nowhere, or to something this person cannot open. Never says which. */
export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-6">
      <div className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-6 shadow-sm">
        <Mark className="h-12 w-12" />
        <h1 className="text-2xl font-bold tracking-tight">Page not found</h1>
        <p className="text-sm">This page doesn&apos;t exist, or your account can&apos;t open it. If you think you should have access, ask an admin.</p>
        <Link href="/" className="rounded-xl bg-brand px-4 py-3 text-center font-semibold text-brand-ink shadow-sm">
          Go to the start
        </Link>
      </div>
    </main>
  );
}
