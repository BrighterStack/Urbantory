import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createBunosClient } from "@/lib/auth/bunos";
import { LOGIN_ATTEMPT_LIMIT, LOGIN_WINDOW_MS, SESSION_COOKIE_OPTIONS, checkRateLimit, clientIp, publicOrigin, safeNextPath } from "@/lib/auth/rules";

/**
 * Starts "Sign in with Google". The sign-in itself happens at BUN OS, so it is the same account
 * as everywhere else; this app never sees a Google password. BUN OS sends the person back to
 * /api/auth/callback with a one-time code that only this browser can redeem.
 */
export async function GET(request: Request) {
  const origin = publicOrigin(request);
  const fail = () => NextResponse.redirect(new URL("/login?error=google", origin ?? request.url), { status: 303 });
  if (!origin) return fail();
  if (!checkRateLimit(`google:${clientIp(request.headers)}`, LOGIN_ATTEMPT_LIMIT * 2, LOGIN_WINDOW_MS).ok) return fail();

  const supabase = await createBunosClient();
  if (!supabase) return fail();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/api/auth/callback`, skipBrowserRedirect: true },
  });
  if (error || !data.url) return fail();

  // Where to land afterwards is kept in a short-lived cookie, never in the address sent to Google.
  const next = safeNextPath(new URL(request.url).searchParams.get("next"));
  (await cookies()).set("login-next", next, { ...SESSION_COOKIE_OPTIONS, maxAge: 600 });
  return NextResponse.redirect(data.url, { status: 303 });
}
