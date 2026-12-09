// Pure sign-in rules. No network or database, so every security decision here is unit-tested.

/** The one message shown for any failed sign-in. Never reveals whether the email exists. */
export const SIGN_IN_FAILED_MESSAGE = "Incorrect email or password.";

export const LOGIN_ATTEMPT_LIMIT = 10;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_PASSWORD_LENGTH = 1024;

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type BunosAuthConfig = { url: string; key: string };

/**
 * BUN OS's Supabase address and PUBLIC key. Refuses a secret key outright: this app must never
 * hold a key that can read or change BUN OS data.
 */
export function readBunosAuthConfig(env: Record<string, string | undefined> = process.env): BunosAuthConfig | null {
  const url = env.BUNOS_SUPABASE_URL?.trim();
  const key = env.BUNOS_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) return null;
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(url.replace(/\/$/, ""))) return null;
  if (looksLikeSecretKey(key)) return null;
  return { url: url.replace(/\/$/, ""), key };
}

export function looksLikeSecretKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  // Older keys are tokens with the role written inside them.
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { role?: string };
      return payload.role !== "anon";
    } catch {
      return true;
    }
  }
  return false;
}

/** Session cookies: hidden from page scripts, HTTPS only in production, not sent from other sites. */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

/**
 * Where to send someone after sign-in. Only a path inside this app is allowed, so a crafted
 * link cannot bounce a person to another site.
 */
export function safeNextPath(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 2000) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "/";
  if (raw === "/login" || raw.startsWith("/login?") || raw.startsWith("/api/")) return "/";
  return raw;
}

// ---------------------------------------------------------------------------
// Request checks
// ---------------------------------------------------------------------------

/** A form or fetch from another website is refused. Browsers always send Origin on a POST. */
export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.split(",")[0].trim().toLowerCase();
  } catch {
    return false;
  }
}

/**
 * This app's own public address (https://host), worked out from the request. Null if the host
 * looks wrong. BUN OS only ever sends people back to addresses on its allow-list, so a forged
 * host cannot redirect a sign-in elsewhere.
 */
export function publicOrigin(request: { headers: Headers; url: string }): string | null {
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) return null;
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0].trim();
  const proto = forwarded === "http" || forwarded === "https" ? forwarded : new URL(request.url).protocol.replace(":", "");
  return `${proto}://${host}`;
}

export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

// ---------------------------------------------------------------------------
// Rate limiting (per server instance; enough to slow password guessing)
// ---------------------------------------------------------------------------

export type RateLimitResult = { ok: true } | { ok: false; retryAfterSeconds: number };

const attempts = new Map<string, number[]>();

export function checkRateLimit(key: string, limit: number, windowMs: number, now: number = Date.now()): RateLimitResult {
  const recent = (attempts.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) {
    attempts.set(key, recent);
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
  }
  recent.push(now);
  attempts.set(key, recent);
  if (attempts.size > 10_000) {
    for (const [k, times] of attempts) {
      if (times.every((t) => now - t >= windowMs)) attempts.delete(k);
    }
  }
  return { ok: true };
}

export function resetRateLimits(): void {
  attempts.clear();
}

/**
 * Local try-out only: lets a developer open the screens on their own machine without a BUN OS
 * sign-in, against a throwaway database. It can never be on in the live app, because BOTH must hold:
 *   1. the app is not a production build (the live app always is), and
 *   2. the database is on this same machine (the live database never is).
 */
export function localTestUserId(env: Record<string, string | undefined> = process.env): string | null {
  if (env.NODE_ENV === "production") return null;
  const id = env.LOCAL_TEST_USER_ID;
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  try {
    const host = new URL(env.DATABASE_URL ?? "").hostname;
    return host === "127.0.0.1" || host === "localhost" ? id : null;
  } catch {
    return null;
  }
}
