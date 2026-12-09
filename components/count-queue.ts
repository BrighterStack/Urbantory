// Counts waiting on this phone to be sent. Used only in the browser.
// A count is kept here until the server confirms it. Each has its own id, so sending it
// twice (bad signal, double tap) still stores it once.

export type QueuedCount = {
  clientId: string;
  locationId: string;
  areaId: string;
  areaName: string;
  savedAt: string;
  entries: { itemId: string; qty: Record<string, number> }[];
  /** Items the counter was asked to count again before sending. */
  recounted?: string[];
};

const KEY = "counts-waiting-v1";

export function readQueue(): QueuedCount[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: QueuedCount[]) {
  localStorage.setItem(KEY, JSON.stringify(queue));
  window.dispatchEvent(new Event("counts-waiting-changed"));
}

export function addToQueue(count: QueuedCount) {
  writeQueue([...readQueue().filter((c) => c.clientId !== count.clientId), count]);
}

export type SendResult = { sent: number; waiting: number; problems: string[] };

let sending: Promise<SendResult> | null = null;

/** Tries to send everything waiting. Counts the server refuses for good are dropped and reported. */
export function sendQueue(): Promise<SendResult> {
  sending ??= (async () => {
    const result: SendResult = { sent: 0, waiting: 0, problems: [] };
    for (const count of readQueue()) {
      try {
        const res = await fetch(`/sites/${count.locationId}/count/sync`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ areaId: count.areaId, clientId: count.clientId, entries: count.entries, recounted: count.recounted ?? [], countedAt: count.savedAt }),
        });
        // Only the server's own "saved" answer counts. If the sign-in has run out the phone is
        // sent to the sign-in page instead, which must not be mistaken for success.
        const saved = res.ok && !res.redirected ? ((await res.json().catch(() => null)) as { ok?: boolean } | null) : null;
        if (saved?.ok === true) {
          result.sent += 1;
        } else if (res.ok || res.redirected) {
          continue;
        } else if (res.status === 400 || res.status === 403) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          result.problems.push(`${count.areaName}: ${body?.error ?? "not accepted"}`);
        } else {
          continue; // signed out or server trouble: keep it and try again later
        }
        writeQueue(readQueue().filter((c) => c.clientId !== count.clientId));
      } catch {
        break; // no signal: stop and keep the rest
      }
    }
    result.waiting = readQueue().length;
    return result;
  })().finally(() => {
    sending = null;
  });
  return sending;
}

export const draftKey = (locationId: string, areaId: string) => `count-draft:${locationId}:${areaId}`;
