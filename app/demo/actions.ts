"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { fillDemo, openDemo } from "@/lib/demo";
import { asServer, asUser, listRoles } from "@/lib/db";

/**
 * Opens demo mode for the signed-in person: makes the demo locations if needed, gives them
 * access, and fills any that are empty. Only people who already have a role at a real location
 * can use it, and only an admin somewhere can start the demo over.
 */
export async function openDemoAction(form: FormData) {
  const user = await requireUser();
  const roles = (await asUser(user.id, listRoles)).filter((r) => !r.isDemo);
  if (roles.length === 0) redirect("/");
  const fresh = form.get("fresh") === "1" && roles.some((r) => r.role === "admin");

  let ok = true;
  try {
    const demo = await asServer((q) => openDemo(q, user.id, fresh));
    for (const d of demo) {
      if (d.empty) await fillDemo((fn) => asUser(user.id, fn), d.id, user.id, d.brand);
    }
  } catch (err) {
    console.error("Demo could not be opened:", err instanceof Error ? err.message : "unknown");
    ok = false;
  }
  redirect(ok ? "/corp?demo=1" : "/demo?error=1");
}
