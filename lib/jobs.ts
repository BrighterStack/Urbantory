import { asServer, type Queryable } from "./db";
import { ALERT_TITLE } from "./invoices/data";

// Work that must happen whether or not anyone has the app open: the clock-based alerts
// (late delivery, missed count, delivery with no invoice, below minimum) and handing new
// alerts to BUN OS, which sends the texts.

/** Raises the clock-based alerts for every active site. Returns how many sites were checked. */
export async function raiseAllDueAlerts(q: Queryable): Promise<number> {
  const sites = (await q.query(`select id from location where active and not is_demo`)).rows as { id: string }[];
  for (const s of sites) await q.query(`select app.raise_due_alerts($1)`, [s.id]);
  return sites.length;
}

export function bunosAlertsConfigured(): boolean {
  const url = process.env.BUNOS_API_URL?.trim() ?? "";
  return /^https:\/\//i.test(url) && !!process.env.BUNOS_API_KEY?.trim();
}

type PendingAlert = { id: string; locationId: string; locationName: string; type: string; payload: Record<string, unknown>; createdAt: string };

/**
 * Hands alerts that BUN OS has not had yet to BUN OS, one at a time, and marks each one once
 * BUN OS accepts it. Does nothing until BUNOS_API_URL and BUNOS_API_KEY are set.
 * `post` exists so tests can stand in for BUN OS.
 */
export async function deliverAlerts(
  q: Queryable,
  post: (alert: PendingAlert & { title: string }) => Promise<boolean> = postToBunos,
): Promise<number> {
  const pending = (
    await q.query(
      `select a.id, a.location_id as "locationId", l.name as "locationName", a.type::text as type, a.payload,
              to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "createdAt"
       from alert a join location l on l.id = a.location_id
       where a.sent_to_bunos_at is null and a.resolved_at is null and not l.is_demo
         and a.created_at > now() - interval '3 days'
       order by a.created_at limit 50`,
    )
  ).rows as PendingAlert[];
  let sent = 0;
  for (const a of pending) {
    const ok = await post({ ...a, title: ALERT_TITLE[a.type] ?? a.type }).catch(() => false);
    if (!ok) break; // BUN OS is not answering; try again next time rather than hammering it.
    await q.query(`update alert set sent_to_bunos_at = now() where id = $1`, [a.id]);
    sent += 1;
  }
  return sent;
}

async function postToBunos(alert: PendingAlert & { title: string }): Promise<boolean> {
  const res = await fetch(process.env.BUNOS_API_URL!.trim(), {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.BUNOS_API_KEY!.trim()}`, "Content-Type": "application/json", "Idempotency-Key": alert.id },
    body: JSON.stringify({
      source: "urbantory",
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

/** One round of background work. Never throws: a failure is logged and the next round tries again. */
export async function runBackgroundRound(): Promise<void> {
  try {
    await asServer(async (q) => {
      await raiseAllDueAlerts(q);
      if (bunosAlertsConfigured()) await deliverAlerts(q);
    });
  } catch (err) {
    console.error("Background round failed:", err instanceof Error ? err.message : "unknown");
  }
}

const EVERY_MS = 15 * 60 * 1000;
const shared = globalThis as unknown as { __urbantoryJobs?: boolean };

/** Starts the repeating background round, once per server. */
export function startBackgroundJobs(): void {
  if (shared.__urbantoryJobs || !process.env.DATABASE_URL) return;
  shared.__urbantoryJobs = true;
  // A short wait first, so a restart during a deploy is not slowed down.
  setTimeout(() => void runBackgroundRound(), 60_000).unref();
  setInterval(() => void runBackgroundRound(), EVERY_MS).unref();
}
