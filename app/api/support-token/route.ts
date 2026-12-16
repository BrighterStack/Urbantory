import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { mintSupportToken } from "@/lib/support-token";

/** A one-hour pass to the support chat, for the signed-in person only. Null when the chat is not set up. */
export async function GET() {
  const user = await getCurrentUser();
  const headers = { "Cache-Control": "no-store" };
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401, headers });
  return NextResponse.json({ token: mintSupportToken(user) }, { headers });
}
