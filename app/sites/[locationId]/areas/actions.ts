"use server";

import { redirect } from "next/navigation";
import { saveArea, saveWalkOrder } from "@/lib/data";
import { act, checked, num, siteIdFrom, text, withNotice } from "@/lib/site";

export async function saveAreaAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/areas`;
  const id = text(form, "id") || null;
  const saved = await act(locationId, path, (q) =>
    saveArea(q, locationId, {
      id,
      name: text(form, "name"),
      sortOrder: Math.trunc(num(form, "sortOrder") ?? 0),
      active: id ? checked(form, "active") : true,
    }),
  );
  redirect(withNotice(path, saved ? "ok" : "error", saved ? "Saved." : "Only a manager or admin can change storage areas."));
}

export async function saveWalkOrderAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const areaId = text(form, "areaId");
  const path = `/sites/${locationId}/areas/${areaId}`;
  const positions: { itemId: string; position: number }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("pos|") || typeof value !== "string") continue;
    const n = Number(value);
    positions.push({ itemId: name.slice(4), position: Number.isFinite(n) && value.trim() !== "" ? n : Number.MAX_SAFE_INTEGER });
  }
  const saved = await act(locationId, path, (q) => saveWalkOrder(q, locationId, areaId, positions));
  redirect(withNotice(path, saved ? "ok" : "error", saved ? "Walk order saved." : "Only a buyer, manager or admin can change the walk order."));
}
