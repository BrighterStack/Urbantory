"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { UserError, getSupplier, saveSupplier } from "@/lib/data";
import { can, getSite } from "@/lib/db";
import { emailConfigured, isEmail, sendEmail } from "@/lib/email";
import { appOrigin } from "@/lib/order-message";
import { closePriceCheck, createPriceCheck, markPriceCheckSent, priceCheckLink, priceCheckText, setSupplierPriceCheckDays } from "@/lib/price-check";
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

// ---- price checks ----------------------------------------------------------------------

function supplierPath(form: FormData) {
  const locationId = siteIdFrom(form);
  const supplierId = text(form, "supplierId");
  return { locationId, supplierId, path: `/sites/${locationId}/suppliers/${supplierId}` };
}

/** How often this supplier is asked to confirm prices: "" = the location's rhythm, or a number of days (0 = never). */
export async function priceCheckRhythmAction(form: FormData) {
  const { locationId, supplierId, path } = supplierPath(form);
  const raw = text(form, "days");
  await act(locationId, path, (q) => setSupplierPriceCheckDays(q, locationId, supplierId, raw === "" ? null : Number(raw)));
  redirect(withNotice(path, "ok", "Saved."));
}

/** Starts a price check now. The app emails it when it can; otherwise the page shows the message to send yourself. */
export async function askPricesAction(form: FormData) {
  const { locationId, supplierId, path } = supplierPath(form);
  const made = await act(locationId, path, async (q, user) => {
    const site = await getSite(q, locationId);
    if (!site || !can(site, "buyer", "manager", "admin")) throw new UserError("Only a buyer, manager or admin can ask for prices.");
    const supplier = await getSupplier(q, locationId, supplierId);
    if (!supplier) throw new UserError("Supplier not found.");
    return { site, supplier, check: await createPriceCheck(q, locationId, supplierId, user.id), replyTo: user.email };
  });
  const { site, supplier, check, replyTo } = made;
  const origin = appOrigin(await headers());
  if (site.isDemo || !origin || !isEmail(supplier.email) || !(await emailConfigured())) {
    redirect(withNotice(path, "ok", "Price check ready. Send the message below to the supplier."));
  }
  try {
    await sendEmail({
      to: supplier.email!,
      subject: `Price check from ${site.name}`,
      text: priceCheckText(site.name, check.products, priceCheckLink(origin!, check.token)),
      replyTo,
      fromName: site.name,
      idempotencyKey: `price-check-${check.id}`,
    });
  } catch {
    redirect(withNotice(path, "error", "The email could not be sent. Send the message below yourself."));
  }
  await act(locationId, path, (q) => markPriceCheckSent(q, locationId, check.id, "email"));
  redirect(withNotice(path, "ok", `Price check emailed to ${supplier.email}.`));
}

/** The person sent the message from their own email or messages app. */
export async function priceCheckSentAction(form: FormData) {
  const { locationId, path } = supplierPath(form);
  const checkId = text(form, "checkId");
  await act(locationId, path, (q) => markPriceCheckSent(q, locationId, checkId, "own_app"));
  redirect(withNotice(path, "ok", "Marked as sent."));
}

/** Put the supplier's new prices into the catalog, or set their answer aside. */
export async function closePriceCheckAction(form: FormData) {
  const { locationId, path } = supplierPath(form);
  const apply = text(form, "apply") === "1";
  const changed = await act(locationId, path, (q, user) => closePriceCheck(q, locationId, text(form, "checkId"), user.id, apply));
  redirect(withNotice(path, "ok", apply ? `${changed} price${changed === 1 ? "" : "s"} updated.` : "Set aside. No prices were changed."));
}
