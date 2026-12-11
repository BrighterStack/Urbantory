"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { addToQueue, draftKey, readQueue, sendQueue } from "./count-queue";

type SheetItem = {
  id: string;
  name: string;
  /** holds: what one of this unit is in the smallest unit, e.g. "= 24 each". Empty for the smallest unit. */
  units: { unit: string; holds?: string }[];
  last: string;
  par?: string;
  category?: string;
  /** How the item arrives from each supplier, e.g. "35 lb jug · Ironbridge". */
  packs?: string[];
};
type Draft = { clientId: string; values: Record<string, string> };

/**
 * The count sheet. Works with no signal: what is typed is kept on the phone as you go, and a
 * submitted count waits on the phone until it can be sent.
 */
export function CountForm({ locationId, areaId, areaName, items }: { locationId: string; areaId: string; areaName: string; items: SheetItem[] }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Items the server asked to be counted again (amount higher than possible). Asked once per count.
  const [recount, setRecount] = useState<Record<string, string> | null>(null);
  const key = draftKey(locationId, areaId);

  // Pick up a count that was started earlier on this phone.
  useEffect(() => {
    let saved: Draft | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {}
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable after the page is on the phone
    setDraft(saved?.clientId ? saved : { clientId: crypto.randomUUID(), values: {} });
  }, [key]);

  function change(field: string, value: string) {
    setDraft((d) => {
      if (!d) return d;
      const next = { ...d, values: { ...d.values, [field]: value } };
      localStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const byItem = new Map<string, Record<string, number>>();
    for (const [field, raw] of Object.entries(draft.values)) {
      if (raw.trim() === "") continue;
      const n = Number(raw);
      const [itemId, unit] = field.split("|");
      if (!Number.isFinite(n) || n < 0) {
        setMessage("Amounts must be 0 or more.");
        return;
      }
      byItem.set(itemId, { ...(byItem.get(itemId) ?? {}), [unit]: n });
    }
    if (byItem.size === 0) {
      setMessage("Enter at least one amount.");
      return;
    }
    setBusy(true);
    const entries = [...byItem].map(([itemId, qty]) => ({ itemId, qty }));
    if (!recount && navigator.onLine) {
      // Ask once whether anything looks too high. No answer (no signal) never holds up a count.
      try {
        const stop = new AbortController();
        const timer = window.setTimeout(() => stop.abort(), 4000);
        const res = await fetch(`/sites/${locationId}/count/check`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ areaId, entries }),
          signal: stop.signal,
        });
        window.clearTimeout(timer);
        const body = res.ok && !res.redirected ? ((await res.json().catch(() => null)) as { recount?: { itemId: string; expected: number; unit: string }[] } | null) : null;
        if (body?.recount?.length) {
          setRecount(Object.fromEntries(body.recount.map((g) => [g.itemId, `Expected about ${g.expected} ${g.unit} at most. Count this again.`])));
          setMessage("Some amounts look too high. Count the marked items again, fix them if needed, then submit.");
          setBusy(false);
          window.scrollTo({ top: 0 });
          return;
        }
      } catch {}
    }
    addToQueue({
      clientId: draft.clientId,
      locationId,
      areaId,
      areaName,
      savedAt: new Date().toISOString(),
      entries,
      recounted: recount ? Object.keys(recount) : [],
    });
    localStorage.removeItem(key);
    const result = await sendQueue();
    setBusy(false);
    const stillWaiting = readQueue().some((c) => c.clientId === draft.clientId);
    if (result.problems.length > 0 && !stillWaiting) {
      setDraft({ clientId: crypto.randomUUID(), values: draft.values });
      setRecount(null);
      setMessage(result.problems.join(" "));
      return;
    }
    const note = stillWaiting ? "No signal. The count is saved on this phone and will send by itself when you are back online." : "Count saved.";
    // With no signal, go straight to the stored copy of the count list.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full page load is what reaches the stored copy
    if (stillWaiting && !navigator.onLine) window.location.assign(`/sites/${locationId}/count`);
    else router.push(`/sites/${locationId}/count?ok=${encodeURIComponent(note)}`);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p className="text-sm opacity-70">
        Enter what is on the shelf. Use 0 for none. Leave an item blank to skip it. This works without signal once the page is open.
      </p>
      {message ? (
        <p role="alert" className="rounded-lg bg-red-600/10 p-3 text-sm text-red-700 dark:text-red-300">
          {message}
        </p>
      ) : null}
      <div className="sheet-wrap">
        <table className="sheet min-w-[40rem]">
          <thead>
            <tr>
              <th>Item</th>
              <th>How it comes</th>
              <th className="text-right!">Last count</th>
              <th className="text-right!">Par</th>
              <th className="text-right!">Count now</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className={recount?.[item.id] ? "bg-amber-500/15" : ""}>
                <td className="px-2! py-1.5!">
                  <span className="block font-medium">{item.name}</span>
                  {item.category ? <span className="block text-xs text-muted">{item.category}</span> : null}
                  {recount?.[item.id] ? <span className="block text-xs font-semibold text-amber-800 dark:text-amber-300">{recount[item.id]}</span> : null}
                </td>
                <td className="px-2! text-xs text-muted">
                  {item.packs?.length ? item.packs.map((p) => <span key={p} className="block">{p}</span>) : "—"}
                </td>
                <td className="whitespace-nowrap px-2! text-right tabular-nums text-muted">{item.last}</td>
                <td className="whitespace-nowrap px-2! text-right tabular-nums text-muted">{item.par ?? "—"}</td>
                <td className="px-2! py-1!">
                  <div className="flex justify-end gap-2">
                    {item.units.map((u) => {
                      const field = `${item.id}|${u.unit}`;
                      return (
                        <label key={u.unit} className="flex items-center gap-1.5 text-sm font-semibold">
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            disabled={!draft}
                            value={draft?.values[field] ?? ""}
                            onChange={(e) => change(field, e.target.value)}
                            className="w-20 rounded-md border border-line bg-surface px-2 py-1.5 text-right text-base font-normal text-foreground outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-60"
                          />
                          <span className="flex min-w-12 flex-col leading-tight">
                            <span>{u.unit}</span>
                            {u.holds ? <span className="text-[11px] font-normal text-muted">{u.holds}</span> : null}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        type="submit"
        disabled={busy || !draft}
        className="sticky bottom-20 lg:bottom-4 inline-flex items-center justify-center rounded-xl bg-brand px-4 py-3 text-base font-semibold text-brand-ink shadow-sm disabled:opacity-60"
      >
        {busy ? "Saving…" : "Submit count"}
      </button>
    </form>
  );
}

/** Shows counts still waiting on this phone and sends them when there is signal. */
export function WaitingCounts() {
  const [waiting, setWaiting] = useState(0);
  const [problems, setProblems] = useState<string[]>([]);
  const router = useRouter();

  useEffect(() => {
    const refresh = () => setWaiting(readQueue().length);
    const send = async () => {
      if (readQueue().length === 0) return;
      const result = await sendQueue();
      if (result.problems.length) setProblems(result.problems);
      if (result.sent > 0) router.refresh();
    };
    refresh();
    void send();
    window.addEventListener("online", send);
    window.addEventListener("counts-waiting-changed", refresh);
    const timer = window.setInterval(send, 30_000);
    return () => {
      window.removeEventListener("online", send);
      window.removeEventListener("counts-waiting-changed", refresh);
      window.clearInterval(timer);
    };
  }, [router]);

  if (waiting === 0 && problems.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-amber-500/15 p-3 text-sm">
      {waiting > 0 ? (
        <p>
          {waiting} count{waiting === 1 ? " is" : "s are"} saved on this phone and waiting for signal. Keep this page open, or come back to it when you are
          online.
        </p>
      ) : null}
      {problems.map((p) => (
        <p key={p}>Not saved — {p}</p>
      ))}
    </div>
  );
}
