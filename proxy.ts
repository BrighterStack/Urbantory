import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_OPTIONS, localTestUserId, readBunosAuthConfig } from "@/lib/auth/rules";

// Runs before every page and API request. Two jobs:
//   1. Keep the session fresh (pages cannot set cookies themselves).
//   2. Send anyone who is not signed in to the sign-in page.
// This is the first gate only. Each page and API route still checks the person and their role
// itself, and the database checks again.

const PUBLIC_PATHS = new Set(["/login", "/api/auth/login", "/api/auth/google", "/api/auth/callback", "/sw.js", "/api/inbound/resend"]);

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  let response = NextResponse.next({ request });
  let signedIn = localTestUserId() !== null;

  const config = readBunosAuthConfig();
  if (config && !signedIn) {
    const supabase = createServerClient(config.url, config.key, {
      cookieOptions: SESSION_COOKIE_OPTIONS,
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, { ...options, ...SESSION_COOKIE_OPTIONS });
          }
        },
      },
    });
    const { data, error } = await supabase.auth.getUser();
    signedIn = !error && !!data.user;
  }

  // /o/<long random token> is the order page a supplier opens from an order message. It shows that one order only.
  // /p/<long random token> is a price check a supplier answers, in the same way.
  if (signedIn || PUBLIC_PATHS.has(pathname) || /^\/[op]\/[0-9a-f-]{36}$/i.test(pathname)) return response;

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }

  const loginUrl = new URL("/login", request.url);
  if (pathname !== "/") loginUrl.searchParams.set("next", pathname + search);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Everything except Next.js's own static files.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
