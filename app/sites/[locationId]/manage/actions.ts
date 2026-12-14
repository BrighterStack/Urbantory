"use server";

import { redirect } from "next/navigation";
import { normalizeEmail } from "@/lib/auth/rules";
import { requireUser } from "@/lib/auth/session";
import { UserError, cleanUnits } from "@/lib/data";
import { setPriceCheckDefault } from "@/lib/price-check";
import { isEmail } from "@/lib/email";
import { INVOICE_POSTING, ORDER_APPROVAL, ROLES, addWaitingPerson, asUser, dismissWaitingPerson, grantRole, renameSite, revokeRole, saveSiteSettings, type Role } from "@/lib/db";

// Every action: (1) the person must be signed in, (2) the input is checked, (3) the change runs
// as that person, so the database itself refuses it unless they are an admin of this site.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function back(locationId: string, kind: "ok" | "error", message: string): never {
  redirect(`/sites/${locationId}/manage?${kind}=${encodeURIComponent(message)}`);
}

function siteId(formData: FormData): string {
  const id = String(formData.get("locationId") ?? "");
  if (!UUID.test(id)) redirect("/");
  return id;
}

function friendly(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (message.includes("at least one admin")) return "A site must keep at least one admin.";
  if (message.includes("demo location")) return "People cannot be added or removed in a demo location.";
  if (message.includes("row-level security")) return "Only an admin of this site can do that.";
  console.error("Admin action failed", message);
  return "That didn't work. Please try again.";
}

export async function grantRoleAction(formData: FormData) {
  const user = await requireUser();
  const locationId = siteId(formData);
  const email = normalizeEmail(formData.get("email"));
  const role = String(formData.get("role") ?? "") as Role;
  if (!email) back(locationId, "error", "Enter a valid email address.");
  if (!ROLES.includes(role)) back(locationId, "error", "Choose a role.");

  try {
    await asUser(user.id, (q) => grantRole(q, locationId, email, role));
  } catch (err) {
    back(locationId, "error", friendly(err));
  }
  back(locationId, "ok", `${email} is now ${role}.`);
}

/** Add someone from the "signed in, waiting" list, or hide them from it. */
export async function waitingPersonAction(formData: FormData) {
  const user = await requireUser();
  const locationId = siteId(formData);
  const userId = String(formData.get("userId") ?? "");
  if (!UUID.test(userId)) back(locationId, "error", "That person could not be found.");
  const hide = formData.get("hide") === "1";
  const role = String(formData.get("role") ?? "") as Role;
  if (!hide && !ROLES.includes(role)) back(locationId, "error", "Choose a role.");

  let done = false;
  try {
    done = await asUser(user.id, (q) => (hide ? dismissWaitingPerson(q, locationId, userId) : addWaitingPerson(q, locationId, userId, role)));
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    back(locationId, "error", message.includes("Only an admin") ? "Only an admin of this site can do that." : friendly(err));
  }
  if (!done) back(locationId, "error", "That person is no longer on the list.");
  back(locationId, "ok", hide ? "Removed from the list." : `Added as ${role}. They can open the app now.`);
}

export async function revokeRoleAction(formData: FormData) {
  const user = await requireUser();
  const locationId = siteId(formData);
  const roleRowId = String(formData.get("roleRowId") ?? "");
  if (!UUID.test(roleRowId)) back(locationId, "error", "That role could not be found.");

  let removed = false;
  try {
    removed = await asUser(user.id, (q) => revokeRole(q, locationId, roleRowId));
  } catch (err) {
    back(locationId, "error", friendly(err));
  }
  if (!removed) back(locationId, "error", "Only an admin of this site can do that.");
  back(locationId, "ok", "Role removed.");
}

export async function renameSiteAction(formData: FormData) {
  const user = await requireUser();
  const locationId = siteId(formData);
  const siteName = String(formData.get("siteName") ?? "").trim();
  if (!siteName || siteName.length > 120) back(locationId, "error", "The name must be between 1 and 120 characters.");

  let changed = false;
  try {
    changed = await asUser(user.id, (q) => renameSite(q, locationId, siteName));
  } catch (err) {
    back(locationId, "error", friendly(err));
  }
  if (!changed) back(locationId, "error", "Only an admin of this site can do that.");
  back(locationId, "ok", "Name saved.");
}

/** How often suppliers are asked to confirm their prices, unless a supplier has its own rhythm. */
export async function priceCheckDefaultAction(formData: FormData) {
  const user = await requireUser();
  const locationId = siteId(formData);
  const days = Number(String(formData.get("days") ?? ""));
  try {
    await asUser(user.id, (q) => setPriceCheckDefault(q, locationId, days));
  } catch (err) {
    back(locationId, "error", err instanceof UserError ? err.message : friendly(err));
  }
  back(locationId, "ok", "Saved.");
}

export async function saveSettingsAction(formData: FormData) {
  const user = await requireUser();
  const locationId = siteId(formData);
  const orderApproval = ORDER_APPROVAL.find((v) => v === formData.get("orderApproval"));
  const invoicePosting = INVOICE_POSTING.find((v) => v === formData.get("invoicePosting"));
  const number = (name: string) => {
    const raw = String(formData.get(name) ?? "").trim();
    return raw === "" ? null : Number(raw);
  };
  const threshold = number("invoiceApprovalThreshold");
  const jump = number("priceJumpPct");
  const targetMargin = number("targetMarginPct");
  if (targetMargin != null && !(targetMargin > 0 && targetMargin < 100)) back(locationId, "error", "A target margin must be between 1 and 99%.");
  const day = number("weeklyCountDay");
  if (day != null && !(Number.isInteger(day) && day >= 0 && day <= 6)) back(locationId, "error", "Choose a day for the weekly count.");
  if (!orderApproval || !invoicePosting) back(locationId, "error", "Choose an option for each setting.");
  if (invoicePosting === "approve_above_amount" && !(threshold != null && threshold > 0)) {
    back(locationId, "error", "Enter the dollar amount above which an invoice needs a manager.");
  }
  if (jump != null && !(jump > 0 && jump <= 500)) back(locationId, "error", "The price alert % must be between 1 and 500.");
  const reminderDays = number("invoiceReminderDays") ?? 2;
  if (!(Number.isInteger(reminderDays) && reminderDays >= 1 && reminderDays <= 30)) back(locationId, "error", "The invoice reminder must be between 1 and 30 days.");
  const inbox = String(formData.get("invoiceInboxEmail") ?? "").trim().toLowerCase();
  if (inbox && !isEmail(inbox)) back(locationId, "error", "The invoice inbox address does not look like an email address.");

  const toastId = String(formData.get("toastRestaurantGuid") ?? "").trim().toLowerCase();
  if (toastId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(toastId)) {
    back(locationId, "error", "The Toast restaurant ID is 36 characters, like 1a2b3c4d-0000-0000-0000-000000000000.");
  }

  let changed = false;
  try {
    changed = await asUser(user.id, (q) =>
      saveSiteSettings(q, locationId, { orderApproval: orderApproval!, invoicePosting: invoicePosting!, invoiceApprovalThreshold: threshold, priceJumpPct: jump, targetMarginPct: targetMargin, weeklyCountDay: day, brand: formData.get("brand") === "bao" ? "bao" : "bun", countUnits: cleanUnits(String(formData.get("countUnits") ?? "").split(",")), invoiceReminderDays: reminderDays, invoiceInboxEmail: inbox || null, toastRestaurantGuid: toastId || null }),
    );
  } catch (err) {
    back(locationId, "error", friendly(err));
  }
  if (!changed) back(locationId, "error", "Only an admin of this site can do that.");
  back(locationId, "ok", "Settings saved.");
}
