"use server";

import { redirect } from "next/navigation";
import { closeMonth } from "@/lib/data";
import { act, siteIdFrom, withNotice } from "@/lib/site";

export async function closeMonthAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const page = `/sites/${locationId}/count`;
  const n = await act(locationId, page, (q) => closeMonth(q, locationId));
  redirect(withNotice(page, "ok", `Month-end signed off. ${n} count${n === 1 ? " is" : "s are"} locked.`));
}
