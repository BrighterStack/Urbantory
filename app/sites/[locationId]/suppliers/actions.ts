"use server";

import { redirect } from "next/navigation";
import { saveSupplier } from "@/lib/data";
import { act, checked, num, siteIdFrom, text, withNotice } from "@/lib/site";

export async function saveSupplierAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const id = text(form, "id") || null;
  const base = `/sites/${locationId}/suppliers`;
  const method = text(form, "orderMethod");

  const savedId = await act(locationId, `${base}/${id ?? "new"}`, (q) =>
    saveSupplier(q, locationId, {
      id,
      name: text(form, "name"),
      contactName: text(form, "contactName"),
      email: text(form, "email"),
      phone: text(form, "phone"),
      orderMethod: method === "email" || method === "sms" ? method : null,
      orderDays: form.getAll("orderDays").map((d) => Number(d)),
      cutoffTime: text(form, "cutoffTime") || null,
      leadDays: num(form, "leadDays") ?? 1,
      minimumOrder: num(form, "minimumOrder"),
      codePrefixes: text(form, "codePrefixes").split(/[\s,]+/),
      active: id ? checked(form, "active") : true,
    }),
  );
  if (!savedId) redirect(withNotice(base, "error", "Only a buyer, manager or admin can change suppliers."));
  redirect(withNotice(`${base}/${savedId}`, "ok", "Supplier saved."));
}
