"use server";

import { redirect } from "next/navigation";
import { act, num, siteIdFrom, text, withNotice } from "@/lib/site";
import { logWaste } from "@/lib/waste";

export async function logWasteAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/waste`;
  await act(locationId, path, (q) =>
    logWaste(q, locationId, { itemId: text(form, "itemId"), qty: num(form, "qty"), reason: text(form, "reason"), note: text(form, "note") }),
  );
  redirect(withNotice(path, "ok", "Logged."));
}
