import { after, NextResponse } from "next/server";
import { inboundConfigured, parseReceived, takeInEmail, verifyWebhook } from "@/lib/inbound";
import { getSetting } from "@/lib/settings";

// The mail service (Resend) calls this when a supplier emails a site's invoice address.
// There is no sign-in here, so the signature on the call is the gate: without a valid one,
// nothing is read and nothing is stored.
export async function POST(request: Request) {
  const secret = await getSetting("RESEND_WEBHOOK_SECRET");
  if (!secret || !(await inboundConfigured())) return NextResponse.json({ error: "Not set up." }, { status: 503 });
  // The signature covers the exact bytes sent, so the body is read as text before parsing.
  const raw = await request.text();
  if (raw.length > 1_000_000) return NextResponse.json({ error: "Too large." }, { status: 413 });
  const ok = verifyWebhook(
    secret,
    { id: request.headers.get("svix-id"), timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature") },
    raw,
  );
  if (!ok) return NextResponse.json({ error: "Refused." }, { status: 401 });

  let event = null;
  try {
    event = parseReceived(JSON.parse(raw));
  } catch {
    return NextResponse.json({ error: "Not understood." }, { status: 400 });
  }
  // Other kinds of calls (delivered, bounced...) are accepted and ignored.
  if (!event) return NextResponse.json({ ok: true });

  // Reading an invoice takes a while. Answer straight away and do the work afterwards, so the
  // mail service does not give up and send the same email again.
  const received = event;
  after(async () => {
    try {
      const result = await takeInEmail(received);
      console.log(`Inbound email: ${result.site ? "taken in" : "no site has that address"}, ${result.made} invoice(s), ${result.skipped} skipped.`);
    } catch (err) {
      console.error("Inbound email failed:", err instanceof Error ? err.message : "unknown");
    }
  });
  return NextResponse.json({ ok: true });
}
