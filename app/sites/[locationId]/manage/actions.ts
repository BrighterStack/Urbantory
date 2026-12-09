"use server";

import { redirect } from "next/navigation";
import { normalizeEmail } from "@/lib/auth/rules";
import { requireUser } from "@/lib/auth/session";
import { ROLES, asUser, grantRole, renameSite, revokeRole, type Role } from "@/lib/db";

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
  const entityName = String(formData.get("entityName") ?? "").trim();
  if (!siteName || siteName.length > 120 || !entityName || entityName.length > 120) {
    back(locationId, "error", "Names must be between 1 and 120 characters.");
  }

  let changed = false;
  try {
    changed = await asUser(user.id, (q) => renameSite(q, locationId, siteName, entityName));
  } catch (err) {
    back(locationId, "error", friendly(err));
  }
  if (!changed) back(locationId, "error", "Only an admin of this site can do that.");
  back(locationId, "ok", "Names saved.");
}
