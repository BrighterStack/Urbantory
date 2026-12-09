"use server";

import { redirect } from "next/navigation";
import { submitCount, type CountEntry } from "@/lib/data";
import { act, siteIdFrom, text, withNotice } from "@/lib/site";

export async function submitCountAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const areaId = text(form, "areaId");
  const base = `/sites/${locationId}/count`;

  // Amount fields are named "q|<item id>|<unit>". A blank field means "not counted".
  const byItem = new Map<string, Record<string, number>>();
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("q|") || typeof value !== "string" || value.trim() === "") continue;
    const [, itemId, unit] = name.split("|");
    const n = Number(value);
    if (!itemId || !unit || !Number.isFinite(n)) continue;
    byItem.set(itemId, { ...(byItem.get(itemId) ?? {}), [unit]: n });
  }
  const entries: CountEntry[] = [...byItem].map(([itemId, qty]) => ({ itemId, qty }));

  const result = await act(locationId, `${base}/${areaId}`, (q, user) =>
    submitCount(q, locationId, { areaId, userId: user.id, clientId: text(form, "clientId"), entries }),
  );
  redirect(withNotice(base, "ok", `Count saved: ${result.lines} item${result.lines === 1 ? "" : "s"}.`));
}
