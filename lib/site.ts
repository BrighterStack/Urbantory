import { notFound, redirect } from "next/navigation";
import { requireUser, type CurrentUser } from "@/lib/auth/session";
import { UserError, isUuid } from "@/lib/data";
import { asServer, asUser, getSite, settleAccess, type Queryable, type SiteInfo } from "@/lib/db";

// Helpers shared by every site screen and every form action.

/**
 * For pages: the signed-in person, the site, and the page's own data, all read in one go as that
 * person. If the site is hidden from them, first pick up any role waiting for their email: people
 * often arrive on a link straight to a site, without passing the front door. Still nothing: someone
 * with no access anywhere goes to the front door, which explains it; anyone else sees "not found".
 */
export async function loadSite<T>(
  locationId: string,
  load: (q: Queryable, site: SiteInfo, user: CurrentUser) => Promise<T>,
): Promise<{ user: CurrentUser; site: SiteInfo; data: T }> {
  const user = await requireUser();
  const read = () =>
    asUser(user.id, async (q) => {
      const site = await getSite(q, locationId);
      return site ? { site, data: await load(q, site, user) } : null;
    });
  let result = await read();
  if (!result) {
    const hasAccess = await asServer((q) => settleAccess(q, user));
    if (!hasAccess) redirect("/");
    result = await read();
  }
  if (!result) notFound();
  return { user, ...result };
}

export function withNotice(path: string, kind: "ok" | "error", message: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(message)}`;
}

function friendly(err: unknown): string {
  if (err instanceof UserError) return err.message;
  const message = err instanceof Error ? err.message : "";
  if (message.includes("row-level security")) return "You don't have permission to do that.";
  // Messages the database raises on purpose are written for people.
  for (const known of ["at least one admin", "is locked", "already been submitted", "Only a manager", "is posted", "passed its checks"]) {
    if (message.includes(known)) return message;
  }
  if (message.includes("duplicate key")) return "Something with that name already exists.";
  console.error("Action failed:", message);
  return "That didn't work. Please try again.";
}

/**
 * For form actions: (1) the person must be signed in, (2) the change runs as that person so the
 * database refuses anything their role does not allow, (3) a problem sends them back with a message.
 * Do the redirect for success AFTER this returns, not inside fn.
 */
export async function act<T>(
  locationId: string,
  errorTo: string,
  fn: (q: Queryable, user: CurrentUser) => Promise<T>,
): Promise<T> {
  const user = await requireUser();
  if (!isUuid(locationId)) redirect("/");
  let result: T;
  try {
    result = await asUser(user.id, (q) => fn(q, user));
  } catch (err) {
    redirect(withNotice(errorTo, "error", friendly(err)));
  }
  return result;
}

// ---- reading form fields ---------------------------------------------------

export function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
}

/** A number field. Blank or not a number gives null. */
export function num(form: FormData, name: string): number | null {
  const v = text(form, name);
  if (v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function checked(form: FormData, name: string): boolean {
  return form.get(name) != null;
}

export function siteIdFrom(form: FormData): string {
  const id = text(form, "locationId");
  if (!isUuid(id)) redirect("/");
  return id;
}
