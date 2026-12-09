import { redirect } from "next/navigation";
import { cache } from "react";
import { createBunosClient } from "./bunos";

export type CurrentUser = { id: string; email: string | null };

/**
 * Who is signed in, checked with BUN OS on every request (never trusted from the cookie alone).
 * Someone disabled in BUN OS stops being recognized here as soon as their short-lived token runs out.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const supabase = await createBunosClient();
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email ?? null };
});

/** For pages: sends anyone who is not signed in to the sign-in page. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}
