import { createHmac } from "node:crypto";

// Signs people in to the BrighterStack support chat. The token says who is asking; it is SIGNED,
// not encrypted, so anyone holding it can read it. Put nothing in it that person should not see.
// The secret lives only in a server variable and is never sent to the browser.

export const SUPPORT_TOKEN_SECONDS = 3600;

type Person = { id: string; email: string | null; emailConfirmed: boolean; name?: string | null };

const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Null when the chat is not set up, or when nobody has proved this email is theirs. */
export function mintSupportToken(user: Person, secret = process.env.BRIGHTERSTACK_WIDGET_SECRET, nowMs = Date.now()): string | null {
  const key = secret?.trim();
  // The portal decides who gets in by email address, so an unproven one must never be vouched for.
  if (!key || !user.email || !user.emailConfirmed) return null;
  const now = Math.floor(nowMs / 1000);
  const head = part({ alg: "HS256", typ: "JWT" });
  const body = part({ sub: user.id, name: user.name?.trim().slice(0, 120) || user.email, email: user.email, iat: now, exp: now + SUPPORT_TOKEN_SECONDS });
  return `${head}.${body}.${createHmac("sha256", key).update(`${head}.${body}`).digest("base64url")}`;
}
