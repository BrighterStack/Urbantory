import { createServerClient } from "@supabase/ssr";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { SESSION_COOKIE_OPTIONS, readBunosAuthConfig } from "./rules";

// Sign-in is checked against BUN OS's Supabase, so people use the same account in both apps.
// This app only ever holds BUN OS's public key. All of this runs on the server; the browser
// never talks to BUN OS directly and never sees the session token.

/** For Route Handlers and Server Components. Returns null when sign-in has not been set up. */
export async function createBunosClient() {
  // Read the cookies first, so Next.js always treats callers as per-request (never a saved page).
  const cookieStore = await cookies();
  // The sign-in client reads the clock (to see whether the session has run out). Say so, so that
  // when Next.js prepares a page ahead of a click it waits for the real request instead of
  // running the check early and logging an error. On a real request this returns at once.
  await io();
  const config = readBunosAuthConfig();
  if (!config) return null;

  return createServerClient(config.url, config.key, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, { ...options, ...SESSION_COOKIE_OPTIONS });
          }
        } catch {
          // Server Components cannot set cookies; proxy.ts refreshes the session instead.
        }
      },
    },
  });
}
