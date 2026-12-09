"use client";

import { useEffect, useState } from "react";

const CACHE = "counts-v1";

/**
 * On the Count screen: stores every count sheet on this phone, so they open in the walk-in with
 * no signal. Shows a short line once they are stored.
 */
export function KeepCountsOffline({ pages }: { pages: string[] }) {
  const [stored, setStored] = useState<number | null>(null);
  const list = pages.join("|");

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("caches" in window)) return;
    let cancelled = false;
    (async () => {
      try {
        await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;
        // The very first visit is not yet handled by the worker; wait until it is.
        if (!navigator.serviceWorker.controller) {
          await new Promise<void>((resolve) => navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true }));
        }
        let ok = 0;
        for (const page of [window.location.pathname, ...list.split("|").filter(Boolean)]) {
          const res = await fetch(page, { credentials: "same-origin", headers: { "x-keep-offline": "1" } }).catch(() => null);
          if (res?.ok && !res.redirected) ok += 1;
        }
        if (!cancelled) setStored(Math.max(0, ok - 1));
      } catch {
        // No offline copy on this phone; counting still works with signal.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [list]);

  if (!stored) return null;
  return (
    <p className="text-xs opacity-60">
      {stored} count sheet{stored === 1 ? " is" : "s are"} saved on this phone and will open with no signal.
    </p>
  );
}

/** On the sign-in page: removes the stored count sheets, so the next person on this phone does not see them. */
export function ForgetOfflineCounts() {
  useEffect(() => {
    if ("caches" in window) void caches.delete(CACHE);
  }, []);
  return null;
}
