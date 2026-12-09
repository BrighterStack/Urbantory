import { NextResponse } from "next/server";
import { createBunosClient } from "@/lib/auth/bunos";
import {
  LOGIN_ATTEMPT_LIMIT,
  LOGIN_WINDOW_MS,
  MAX_PASSWORD_LENGTH,
  SIGN_IN_FAILED_MESSAGE,
  checkRateLimit,
  clientIp,
  isSameOrigin,
  normalizeEmail,
} from "@/lib/auth/rules";

// Sign-in events go to the server log (who, when, from where). Passwords are never logged.
function logEvent(event: string, details: Record<string, unknown>) {
  console.info(JSON.stringify({ kind: "auth", event, at: new Date().toISOString(), ...details }));
}

export async function POST(request: Request) {
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json({ error: "Request refused." }, { status: 403 });
  }

  const ip = clientIp(request.headers);
  const limit = checkRateLimit(`login:${ip}`, LOGIN_ATTEMPT_LIMIT, LOGIN_WINDOW_MS);
  if (!limit.ok) {
    logEvent("login_rate_limited", { ip });
    return NextResponse.json(
      { error: "Too many sign-in attempts. Please wait a few minutes and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = normalizeEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || !password || password.length > MAX_PASSWORD_LENGTH) {
    return NextResponse.json({ error: SIGN_IN_FAILED_MESSAGE }, { status: 401 });
  }

  // A second limit per account, so one address cannot be guessed at from many networks.
  const perEmail = checkRateLimit(`login-email:${email}`, LOGIN_ATTEMPT_LIMIT, LOGIN_WINDOW_MS);
  if (!perEmail.ok) {
    logEvent("login_rate_limited", { ip, scope: "account" });
    return NextResponse.json(
      { error: "Too many sign-in attempts. Please wait a few minutes and try again." },
      { status: 429, headers: { "Retry-After": String(perEmail.retryAfterSeconds) } },
    );
  }

  const supabase = await createBunosClient();
  if (!supabase) {
    return NextResponse.json({ error: "Sign-in is not set up yet." }, { status: 503 });
  }

  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    // The real reason stays in the server log. The person always sees the same fixed message.
    logEvent("login_failed", { ip, reason: error?.code ?? error?.name ?? "unknown" });
    return NextResponse.json({ error: SIGN_IN_FAILED_MESSAGE }, { status: 401 });
  }

  logEvent("login_succeeded", { ip, userId: data.user.id });
  return NextResponse.json({ ok: true });
}
