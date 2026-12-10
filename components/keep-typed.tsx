"use client";

import { useEffect, useRef } from "react";

/**
 * Put inside a form. What the person types is remembered in this browser tab, and put back if
 * the page returns with an error, so a refused form does not have to be filled in again.
 * Photos cannot be remembered and must be chosen again. Cleared as soon as the page loads
 * without an error.
 */
export function KeepTyped({ id }: { id: string }) {
  const marker = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const form = marker.current?.closest("form");
    if (!form) return;
    const key = `keep:${window.location.pathname}:${id}`;
    type El = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const fields = () =>
      // form.elements also holds fields that sit outside the form and point at it (table rows do this).
      ([...form.elements] as El[]).filter(
        (el) => Boolean(el.name) && !(el instanceof HTMLButtonElement) && !(el instanceof HTMLInputElement && ["hidden", "file", "password", "submit"].includes(el.type)),
      );

    try {
      const saved = sessionStorage.getItem(key);
      if (saved && new URLSearchParams(window.location.search).has("error")) {
        const values = JSON.parse(saved) as Record<string, string | boolean>;
        for (const el of fields()) {
          const v = values[el.name];
          if (v === undefined) continue;
          if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) el.checked = v === true || v === el.value;
          else if (typeof v === "string") el.value = v;
        }
      } else if (saved) {
        sessionStorage.removeItem(key);
      }
    } catch {
      // Private browsing or a full store: the form simply works as before.
    }

    const save = () => {
      const values: Record<string, string | boolean> = {};
      for (const el of fields()) {
        if (el instanceof HTMLInputElement && el.type === "checkbox") values[el.name] = el.checked;
        else if (el instanceof HTMLInputElement && el.type === "radio") {
          if (el.checked) values[el.name] = el.value;
        } else values[el.name] = el.value;
      }
      try {
        sessionStorage.setItem(key, JSON.stringify(values));
      } catch {
        // ignore
      }
    };
    form.addEventListener("input", save);
    form.addEventListener("change", save);
    form.addEventListener("submit", save);
    return () => {
      form.removeEventListener("input", save);
      form.removeEventListener("change", save);
      form.removeEventListener("submit", save);
    };
  }, [id]);

  return <span ref={marker} hidden />;
}
