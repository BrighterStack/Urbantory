import { processUploads, tidyUploads } from "./invoices/batch";
import { asServer, type Queryable } from "./db";
import { ALERT_TITLE, raiseDueAlerts } from "./invoices/data";
import { emailConfigured } from "./email";
import { appOrigin } from "./order-message";
import { sendDuePriceChecks } from "./price-check";
import { getSetting } from "./settings";
import { ToastError, liveToast, syncToastMenu, toastAccess, type ToastFetch } from "./toast";

// Scheduled jobs: work that must happen whether or not anyone has the app open. The server
// starts them itself on a timer (no outside scheduler to set up), records every run, and a
// group admin can see the last runs and start one by hand on the Connections screen.

/** Raises the clock-based alerts for every active site. Returns how many sites were checked. */
export async function raiseAllDueAlerts(q: Queryable): Promise<number> {
  const sites = (await q.query(`select id from location where active and not is_demo`)).rows as { id: string }[];
  for (const s of sites) await raiseDueAlerts(q, s.id);
  return sites.length;
}

export async function bunosTarget(): Promise<{ url: string; key: string } | null> {
  const url = (await getSetting("BUNOS_API_URL")) ?? "";
  const key = (await getSetting("BUNOS_API_KEY")) ?? "";
  return /^https:\/\//i.test(url) && key ? { url, key } : null;
}

export type OutgoingAlert = {
  id: string;
  locationId: string;
  locationName: string;
  type: string;
  title: string;
  payload: Record<string, unknown>;
  createdAt: string;
};

/**
 * Hands alerts that BUN OS has not had yet to BUN OS, one at a time, and marks each one once
 * BUN OS accepts it. `post` is how one alert is sent (tests stand in for BUN OS).
 */
export async function deliverAlerts(q: Queryable, post: (alert: OutgoingAlert) => Promise<boolean>): Promise<number> {
  const pending = (
    await q.query(
      `select a.id, a.location_id as "locationId", l.name as "locationName", a.type::text as type, a.payload,
              to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "createdAt"
       from alert a join location l on l.id = a.location_id
       where a.sent_to_bunos_at is null and a.resolved_at is null and not l.is_demo
         and a.created_at > now() - interval '3 days'
       order by a.created_at limit 50`,
    )
  ).rows as Omit<OutgoingAlert, "title">[];
  let sent = 0;
  for (const a of pending) {
    const ok = await post({ ...a, title: ALERT_TITLE[a.type] ?? a.type }).catch(() => false);
    if (!ok) break; // BUN OS is not answering; try again next time rather than hammering it.
    await q.query(`update alert set sent_to_bunos_at = now() where id = $1`, [a.id]);
    sent += 1;
  }
  return sent;
}

/** Sends one alert to BUN OS. Also used for the "send a test alert" button. */
export async function postToBunos(target: { url: string; key: string }, alert: OutgoingAlert, test = false): Promise<boolean> {
  const res = await fetch(target.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${target.key}`, "Content-Type": "application/json", "Idempotency-Key": alert.id },
    body: JSON.stringify({
      source: "urbantory",
      test,
      id: alert.id,
      location_id: alert.locationId,
      location_name: alert.locationName,
      type: alert.type,
      title: alert.title,
      details: alert.payload,
      created_at: alert.createdAt,
    }),
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
  });
  return res.ok;
}

// ---- the jobs --------------------------------------------------------------------------

export type JobName = "alerts" | "bunos" | "toast" | "prices";
export type JobInfo = { name: JobName; title: string; schedule: string; what: string };

export const JOBS: JobInfo[] = [
  {
    name: "alerts",
    title: "Check for alerts",
    schedule: "Every 15 minutes",
    what: "Late deliveries, missed counts, deliveries with no invoice, and items below their minimum, at every location.",
  },
  {
    name: "bunos",
    title: "Send alerts to BUN OS",
    schedule: "Every 15 minutes",
    what: "Hands each new alert to BUN OS, which sends the text. Waits until BUN OS is connected.",
  },
  {
    name: "toast",
    title: "Pull the menu from Toast",
    schedule: "Every hour",
    what: "Menu items, modifiers and prices for every location that has a Toast restaurant ID. Only downloads when Toast says the menu changed.",
  },
  {
    name: "prices",
    title: "Ask suppliers to confirm prices",
    schedule: "Once a day",
    what: "Emails each supplier whose price check is due (monthly unless changed under Manage or on the supplier). Waits until email sending is connected.",
  },
];
export const isJobName = (name: string): name is JobName => JOBS.some((j) => j.name === name);

/**
 * Pulls the Toast menu for every site that has a restaurant ID. One site failing does not stop
 * the others. `toast` is how Toast is reached (tests stand in for it).
 */
export async function pullToastMenus(q: Queryable, toast: ToastFetch, force = false): Promise<string> {
  const sites = (await q.query(`select id, name, toast_restaurant_guid as guid from location where active and not is_demo and toast_restaurant_guid is not null order by name`)).rows as {
    id: string;
    name: string;
    guid: string;
  }[];
  if (sites.length === 0) return "No location has a Toast restaurant ID yet (set it under Manage).";
  const notes: string[] = [];
  for (const s of sites) {
    try {
      const r = await syncToastMenu(q, s.id, s.guid, toast, force);
      notes.push(r.changed ? `${s.name}: ${r.items} items, ${r.modifiers} modifiers, ${r.pricesUpdated} recipe price${r.pricesUpdated === 1 ? "" : "s"} updated` : `${s.name}: no change`);
    } catch (err) {
      notes.push(`${s.name}: ${err instanceof ToastError ? err.message : "could not be read"}`);
      if (!(err instanceof ToastError)) console.error("Toast pull failed:", err instanceof Error ? err.message : "unknown");
    }
  }
  return notes.join(". ").slice(0, 900) + ".";
}

async function work(q: Queryable, job: JobName, byHand: boolean): Promise<string | null> {
  if (job === "toast") {
    // The clock comes round every 15 minutes; Toast is only asked once an hour.
    if (!byHand) {
      const recent = (await q.query(`select 1 from job_run where job = 'toast' and ok and finished_at > now() - interval '55 minutes' limit 1`)).rows.length > 0;
      if (recent) return null;
    }
    const access = await toastAccess();
    if (!access) return "Toast is not connected yet, so nothing was pulled.";
    return pullToastMenus(q, liveToast(access), byHand);
  }
  if (job === "prices") {
    if (!byHand) {
      const recent = (await q.query(`select 1 from job_run where job = 'prices' and ok and finished_at > now() - interval '20 hours' limit 1`)).rows.length > 0;
      if (recent) return null;
    }
    if (!(await emailConfigured())) return "Email sending is not connected yet, so nothing was sent. Due price checks can be sent by hand from each supplier's page.";
    const origin = appOrigin(new Headers());
    if (!origin) return "This app's public address is not known, so no links could be made.";
    const sent = await sendDuePriceChecks(q, origin);
    return `Asked ${sent} supplier${sent === 1 ? "" : "s"} to confirm prices.`;
  }
  if (job === "alerts") {
    const before = ((await q.query(`select count(*)::int as n from alert`)).rows[0] as { n: number }).n;
    const sites = await raiseAllDueAlerts(q);
    const after = ((await q.query(`select count(*)::int as n from alert`)).rows[0] as { n: number }).n;
    return `Checked ${sites} location${sites === 1 ? "" : "s"}; ${after - before} new alert${after - before === 1 ? "" : "s"}.`;
  }
  const target = await bunosTarget();
  if (!target) return "BUN OS is not connected yet, so nothing was sent.";
  const sent = await deliverAlerts(q, (a) => postToBunos(target, a));
  return `Sent ${sent} alert${sent === 1 ? "" : "s"} to BUN OS.`;
}

/**
 * Runs one job and records the run. Never throws: a failure is recorded with a plain reason
 * (no details that could carry a key or an address) and the next run tries again.
 */
export async function runJob(q: Queryable, job: JobName, startedBy: string | null = null): Promise<{ ok: boolean; detail: string }> {
  const id = ((await q.query(`insert into job_run (job, started_by) values ($1, $2) returning id`, [job, startedBy])).rows[0] as { id: string }).id;
  let ok = true;
  let detail: string;
  try {
    const done = await work(q, job, startedBy !== null);
    if (done === null) {
      // Not due yet: leave no record of a run that did not happen.
      await q.query(`delete from job_run where id = $1`, [id]);
      return { ok: true, detail: "Not due yet." };
    }
    detail = done;
  } catch (err) {
    ok = false;
    detail = "It did not finish. It will be tried again on the next run.";
    console.error(`Job ${job} failed:`, err instanceof Error ? err.message : "unknown");
  }
  await q.query(`update job_run set finished_at = now(), ok = $2, detail = $3 where id = $1`, [id, ok, detail]);
  // Keep the record short: the last few hundred runs are plenty.
  await q.query(`delete from job_run where id < (select coalesce(max(id), 0) - 400 from job_run)`);
  return { ok, detail };
}

export type JobStatus = JobInfo & { lastRun: string | null; lastOk: boolean | null; lastDetail: string | null; byHand: boolean; runsToday: number };

export async function listJobs(q: Queryable): Promise<JobStatus[]> {
  const rows = (
    await q.query(
      `select distinct on (job) job, to_char(started_at at time zone 'America/New_York', 'Mon FMDD, FMHH12:MI AM') as "lastRun",
              ok as "lastOk", detail as "lastDetail", (started_by is not null) as "byHand",
              (select count(*)::int from job_run r where r.job = j.job and r.started_at > now() - interval '24 hours') as "runsToday"
       from job_run j order by job, started_at desc`,
    )
  ).rows as { job: string; lastRun: string; lastOk: boolean | null; lastDetail: string | null; byHand: boolean; runsToday: number }[];
  const last = new Map(rows.map((r) => [r.job, r]));
  return JOBS.map((j) => {
    const r = last.get(j.name);
    return { ...j, lastRun: r?.lastRun ?? null, lastOk: r?.lastOk ?? null, lastDetail: r?.lastDetail ?? null, byHand: r?.byHand ?? false, runsToday: r?.runsToday ?? 0 };
  });
}

/** One round of every job, started by the clock. */
export async function runBackgroundRound(): Promise<void> {
  void processUploads(); // invoices left over from a restart, or waiting for another try
  try {
    await asServer(async (q) => {
      for (const j of JOBS) await runJob(q, j.name);
      await tidyUploads(q);
    });
  } catch (err) {
    console.error("Background round failed:", err instanceof Error ? err.message : "unknown");
  }
}

const EVERY_MS = 15 * 60 * 1000;
const shared = globalThis as unknown as { __urbantoryJobs?: boolean };

/** Starts the repeating round, once per server. */
export function startBackgroundJobs(): void {
  if (shared.__urbantoryJobs || !process.env.DATABASE_URL) return;
  shared.__urbantoryJobs = true;
  // A short wait first, so a restart during a deploy is not slowed down.
  setTimeout(() => void runBackgroundRound(), 60_000).unref();
  setInterval(() => void runBackgroundRound(), EVERY_MS).unref();
}
