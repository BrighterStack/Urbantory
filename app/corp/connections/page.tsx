import { headers } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { Notice, buttonClass, cardClass, inputClass, secondaryButtonClass } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { asServer, asUser } from "@/lib/db";
import { listJobs } from "@/lib/jobs";
import { appOrigin } from "@/lib/order-message";
import { isGroupAdmin, listSettings, vaultReady } from "@/lib/settings";
import { clearSettingAction, runJobAction, saveSettingAction, sendTestEmailAction, testBunosAction, testToastAction } from "./actions";

// Connections: the keys of outside services, and the scheduled jobs. For the whole group,
// so only an admin of every location can open it. A saved key is never shown again.
export const metadata = { title: "Connections · Urbantory" };

export default function ConnectionsPage({ searchParams }: PageProps<"/corp/connections">) {
  return (
    <Suspense fallback={null}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

const h2 = "text-xs font-semibold uppercase tracking-wider text-muted";

async function Content({ searchParams }: Pick<PageProps<"/corp/connections">, "searchParams">) {
  const user = await requireUser();
  const allowed = await asUser(user.id, (q) => isGroupAdmin(q));
  const shell = (children: React.ReactNode) => (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 md:p-6">
      <Link href="/corp" className="self-start text-sm font-medium text-muted hover:text-foreground">
        ← All locations
      </Link>
      <h1 className="text-xl font-bold tracking-tight md:text-2xl">Connections</h1>
      {children}
    </main>
  );
  if (!allowed) return shell(<p className="text-sm">Only an admin of every location can see and change connections.</p>);

  const { settings, jobs, lastInvoiceEmail } = await asServer(async (q) => ({
    settings: await listSettings(q),
    jobs: await listJobs(q),
    lastInvoiceEmail:
      ((await q.query(`select to_char(max(created_at) at time zone 'America/New_York', 'Mon FMDD, FMHH12:MI AM') as at from invoice where source = 'email'`)).rows[0] as { at: string | null })
        .at ?? null,
  }));
  const origin = appOrigin(await headers());
  const ready = vaultReady();
  const groups = [...new Set(settings.map((s) => s.group))];
  const has = (name: string) => settings.find((s) => s.name === name)?.source !== "none";

  return shell(
    <>
      <Notice query={await searchParams} />
      <p className="text-sm text-muted">
        Keys are locked (encrypted) before they are stored and are never shown again; you only see the last 4 characters. Paste a new one to replace it.
      </p>
      {!ready ? (
        <p role="alert" className="rounded-xl border border-amber-600/30 bg-amber-500/15 p-3 text-sm">
          The app cannot store keys yet: its unlocking key (APP_SECRETS_KEY) is missing in Railway. Keys set as Railway variables still work.
        </p>
      ) : null}

      {groups.map((g) => (
        <section key={g} className="flex flex-col gap-2">
          <h2 className={h2}>{g}</h2>
          <ul className="rows">
            {settings
              .filter((s) => s.group === g)
              .map((s) => (
                <li key={s.name} className="flex flex-col gap-2 px-3 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex flex-col">
                      <span className="font-medium">{s.label}</span>
                      <span className="text-sm text-muted">{s.help}</span>
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${s.source === "none" ? "bg-black/10 dark:bg-white/15" : "bg-green-600/15 text-green-800 dark:text-green-300"}`}
                    >
                      {s.source === "none" ? "Not set" : s.source === "app" ? "Set" : "Set in Railway"}
                    </span>
                  </div>
                  {s.source !== "none" ? (
                    <p className="text-sm">
                      <span className="font-mono">{s.shown}</span>
                      {s.updatedAt ? <span className="text-muted"> · saved {s.updatedAt}</span> : null}
                    </p>
                  ) : null}
                  <div className="flex items-end gap-2">
                    <form action={saveSettingAction} className="flex min-w-0 flex-1 items-end gap-2">
                      <input type="hidden" name="name" value={s.name} />
                      <input
                        name="value"
                        type={s.secret ? "password" : "text"}
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={600}
                        required
                        disabled={!ready}
                        aria-label={s.label}
                        placeholder={s.source === "none" ? "Paste it here" : "Paste a new one to replace it"}
                        className={inputClass}
                      />
                      <button type="submit" disabled={!ready} className={buttonClass}>
                        Save
                      </button>
                    </form>
                    {s.source === "app" ? (
                      <form action={clearSettingAction}>
                        <input type="hidden" name="name" value={s.name} />
                        <button type="submit" className={`${secondaryButtonClass} py-2.5 text-red-700 dark:text-red-400`}>
                          Remove
                        </button>
                      </form>
                    ) : null}
                  </div>
                </li>
              ))}
          </ul>
          {g === "Email (Resend)" ? (
            <div className={`${cardClass} flex flex-col gap-3 text-sm`}>
              <form action={sendTestEmailAction} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium">Test sending</span>
                  <span className="block text-muted">Sends one test email to {user.email ?? "your own address"}.</span>
                </span>
                <button type="submit" disabled={!has("RESEND_API_KEY") || !has("ORDERS_FROM_EMAIL")} className={secondaryButtonClass}>
                  Send me a test email
                </button>
              </form>
              <div className="flex flex-col gap-1 border-t border-line pt-3">
                <span className="font-medium">Invoices by email</span>
                <span className="text-muted">In Resend → Webhooks, add a webhook for the event “email.received” with this address, then paste its signing secret above:</span>
                <code className="overflow-x-auto rounded-lg bg-black/5 px-2 py-1.5 font-mono text-[13px] dark:bg-white/10">{origin ? `${origin}/api/inbound/resend` : "/api/inbound/resend"}</code>
                <span className="text-muted">
                  Then give each location its inbox address under Manage. {lastInvoiceEmail ? `Last invoice received by email: ${lastInvoiceEmail}.` : "No invoice has arrived by email yet."}
                </span>
              </div>
            </div>
          ) : g === "Toast" ? (
            <form action={testToastAction} className={`${cardClass} flex flex-wrap items-center justify-between gap-2 text-sm`}>
              <span>
                <span className="font-medium">Test the connection</span>
                <span className="block text-muted">Signs in to Toast. Nothing in Toast is changed; this app only ever reads.</span>
              </span>
              <button type="submit" disabled={!has("TOAST_API_HOST") || !has("TOAST_CLIENT_ID") || !has("TOAST_CLIENT_SECRET")} className={secondaryButtonClass}>
                Check Toast sign-in
              </button>
            </form>
          ) : (
            <form action={testBunosAction} className={`${cardClass} flex flex-wrap items-center justify-between gap-2 text-sm`}>
              <span>
                <span className="font-medium">Test the connection</span>
                <span className="block text-muted">Sends one alert marked as a test to BUN OS.</span>
              </span>
              <button type="submit" disabled={!has("BUNOS_API_URL") || !has("BUNOS_API_KEY")} className={secondaryButtonClass}>
                Send a test alert
              </button>
            </form>
          )}
        </section>
      ))}

      <section className="flex flex-col gap-2">
        <h2 className={h2}>Scheduled jobs</h2>
        <p className="text-sm text-muted">The server runs these by itself, day and night. Nothing needs to be left open.</p>
        <ul className="rows">
          {jobs.map((j) => (
            <li key={j.name} className="flex items-start justify-between gap-3 px-3 py-3">
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">
                  {j.title} <span className="font-normal text-muted">· {j.schedule}</span>
                </span>
                <span className="text-sm text-muted">{j.what}</span>
                <span className={`text-sm ${j.lastOk === false ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>
                  {j.lastRun ? `Last run ${j.lastRun}${j.byHand ? " (by hand)" : ""}: ${j.lastDetail ?? "running"}` : "Has not run yet."}
                  {j.lastRun ? ` ${j.runsToday} run${j.runsToday === 1 ? "" : "s"} in the last 24 hours.` : ""}
                </span>
              </span>
              <form action={runJobAction}>
                <input type="hidden" name="job" value={j.name} />
                <button type="submit" className={secondaryButtonClass}>
                  Run now
                </button>
              </form>
            </li>
          ))}
        </ul>
      </section>
    </>,
  );
}
