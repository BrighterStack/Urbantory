import { redirect } from "next/navigation";
import { cache } from "react";
import { cookies } from "next/headers";
import { createBunosClient } from "./bunos";
import { localTestUserId } from "./rules";

/** emailConfirmed: BUN OS has proof this email belongs to this person (they clicked a link, or signed in with Google). */
export type CurrentUser = { id: string; email: string | null; emailConfirmed: boolean; name?: string | null };

/**
 * Who is signed in, checked with BUN OS on every request (never trusted from the cookie alone).
 * Someone disabled in BUN OS stops being recognized here as soon as their short-lived token runs out.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const localId = localTestUserId();
  if (localId) {
    await cookies(); // keep pages per-request, as with a real sign-in
    return { id: localId, email: "local-test@example.test", emailConfirmed: false };
  }
  const supabase = await createBunosClient();
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  // Typed in by the person themselves: fine to show, never to decide anything with.
  const name: unknown = data.user.user_metadata?.full_name ?? data.user.user_metadata?.name;
  return {
    id: data.user.id,
    email: data.user.email?.trim().toLowerCase() ?? null,
    emailConfirmed: !!data.user.email_confirmed_at,
    name: typeof name === "string" ? name : null,
  };
});

/** For pages: sends anyone who is not signed in to the sign-in page. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}
