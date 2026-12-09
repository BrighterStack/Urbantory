import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createBunosClient } from "@/lib/auth/bunos";
import { clientIp, publicOrigin, safeNextPath } from "@/lib/auth/rules";

/** Where BUN OS sends the person back after Google. Swaps the one-time code for a session. */
export async function GET(request: Request) {
  const origin = publicOrigin(request) ?? request.url;
  const fail = (reason: string) => {
    console.info(JSON.stringify({ kind: "auth", event: "google_login_failed", at: new Date().toISOString(), ip: clientIp(request.headers), reason }));
    return NextResponse.redirect(new URL("/login?error=google", origin), { status: 303 });
  };
  const code = new URL(request.url).searchParams.get("code");
  if (!code || code.length > 500) return fail("no_code");

  const supabase = await createBunosClient();
  if (!supabase) return fail("not_set_up");
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return fail(error?.code ?? error?.name ?? "unknown");

  const jar = await cookies();
  const next = safeNextPath(jar.get("login-next")?.value);
  jar.delete("login-next");
  console.info(JSON.stringify({ kind: "auth", event: "google_login_succeeded", at: new Date().toISOString(), ip: clientIp(request.headers), userId: data.user.id }));
  return NextResponse.redirect(new URL(next, origin), { status: 303 });
}
