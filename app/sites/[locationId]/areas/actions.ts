"use server";

import { redirect } from "next/navigation";
import { saveArea } from "@/lib/data";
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
