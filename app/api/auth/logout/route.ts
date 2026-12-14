import { NextResponse } from "next/server";
import { createBunosClient } from "@/lib/auth/bunos";
import { isSameOrigin } from "@/lib/auth/rules";

export async function POST(request: Request) {
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json({ error: "Request refused." }, { status: 403 });
  }

  const supabase = await createBunosClient();
  // "local" ends this app's session only; the person stays signed in to BUN OS on their other devices.
  if (supabase) await supabase.auth.signOut({ scope: "local" });

  return new NextResponse(null, { status: 303, headers: { Location: "/login" } });
}
