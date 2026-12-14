"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { ROLES, addWaitingPerson, asUser, dismissWaitingPerson, renameEntity, type Role } from "@/lib/db";

// Every action: the person must be signed in, the input is checked, and the change runs as that
// person, so the database itself refuses it unless they are an admin of the location or company.

const PAGE = "/corp/settings";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const back = (kind: "ok" | "error", message: string): never => redirect(`${PAGE}?${kind}=${encodeURIComponent(message)}`);
const NOT_ALLOWED = "Only an admin can do that.";

export async function renameCompanyAction(form: FormData) {
  const user = await requireUser();
  const entityId = String(form.get("entityId") ?? "");
  const name = String(form.get("name") ?? "").trim();
  if (!UUID.test(entityId)) back("error", "That company could not be found.");
  if (!name || name.length > 120) back("error", "The name must be between 1 and 120 characters.");
  let changed = false;
  try {
    changed = await asUser(user.id, (q) => renameEntity(q, entityId, name));
  } catch (err) {
    console.error("Company rename failed", err instanceof Error ? err.message : "");
    back("error", "That didn't work. Please try again.");
  }
  back(changed ? "ok" : "error", changed ? "Company name saved." : NOT_ALLOWED);
}

/** Add someone from the "signed in, waiting" list to a location, or hide them from the list. */
export async function waitingPersonAction(form: FormData) {
  const user = await requireUser();
  const locationId = String(form.get("locationId") ?? "");
  const userId = String(form.get("userId") ?? "");
  const hide = form.get("hide") === "1";
  const role = String(form.get("role") ?? "") as Role;
  if (!UUID.test(locationId)) back("error", "Choose a location.");
  if (!UUID.test(userId)) back("error", "That person could not be found.");
  if (!hide && !ROLES.includes(role)) back("error", "Choose a role.");

  let done = false;
  try {
    done = await asUser(user.id, (q) => (hide ? dismissWaitingPerson(q, locationId, userId) : addWaitingPerson(q, locationId, userId, role)));
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (!message.includes("Only an admin")) console.error("Adding a waiting person failed", message);
    back("error", message.includes("Only an admin") ? NOT_ALLOWED : "That didn't work. Please try again.");
  }
  if (!done) back("error", "That person is no longer on the list.");
  back("ok", hide ? "Removed from the list." : `Added as ${role}. They can open the app now.`);
}
