import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/rules";
import { getCurrentUser } from "@/lib/auth/session";
import { UserError, isUuid, submitCount, type CountEntry } from "@/lib/data";
import { asUser } from "@/lib/db";

/**
 * Receives a count that was saved on a phone (possibly while offline). Runs as the signed-in
 * person, so the same security rules apply as on the count screen. Sending the same count twice
 * stores it once.
 */
export async function POST(request: Request, { params }: { params: Promise<{ locationId: string }> }) {
  const { locationId } = await params;
  if (!isSameOrigin(request.headers)) return NextResponse.json({ error: "Request refused." }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in again to send this count." }, { status: 401 });

  let body: { areaId?: unknown; clientId?: unknown; entries?: unknown; recounted?: unknown; countedAt?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "That count could not be read." }, { status: 400 });
  }
  if (!isUuid(locationId) || !isUuid(body.areaId) || !isUuid(body.clientId) || !Array.isArray(body.entries) || body.entries.length > 2000) {
    return NextResponse.json({ error: "That count could not be read." }, { status: 400 });
  }
  const entries: CountEntry[] = [];
  for (const e of body.entries as { itemId?: unknown; qty?: unknown }[]) {
    if (!e || !isUuid(e.itemId) || typeof e.qty !== "object" || e.qty === null) continue;
    const qty: Record<string, number> = {};
    for (const [unit, n] of Object.entries(e.qty)) {
      if (typeof n === "number" && Number.isFinite(n) && unit.length <= 20) qty[unit] = n;
    }
    entries.push({ itemId: e.itemId, qty });
  }

  try {
    const result = await asUser(user.id, (q) =>
      submitCount(q, locationId, {
        areaId: body.areaId as string,
        userId: user.id,
        clientId: body.clientId as string,
        entries,
        recounted: Array.isArray(body.recounted) ? body.recounted.filter(isUuid).slice(0, 2000) : [],
        countedAt: typeof body.countedAt === "string" && body.countedAt.length <= 40 ? body.countedAt : null,
      }),
    );
    return NextResponse.json({ ok: true, lines: result.lines });
  } catch (err) {
    if (err instanceof UserError) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof Error && err.message.includes("row-level security")) {
      return NextResponse.json({ error: "You don't have permission to count here." }, { status: 403 });
    }
    console.error("Count sync failed:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Server problem." }, { status: 500 });
  }
}
