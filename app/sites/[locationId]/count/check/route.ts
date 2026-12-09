import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/rules";
import { getCurrentUser } from "@/lib/auth/session";
import { findCountGaps, isUuid, type CountEntry } from "@/lib/data";
import { asUser } from "@/lib/db";

/**
 * Asked by the count sheet just before it saves: are any of these amounts higher than is
 * possible? Saves nothing. Runs as the signed-in person, so they only learn about their own site.
 */
export async function POST(request: Request, { params }: { params: Promise<{ locationId: string }> }) {
  const { locationId } = await params;
  if (!isSameOrigin(request.headers)) return NextResponse.json({ error: "Request refused." }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { areaId?: unknown; entries?: unknown } | null;
  if (!body || !isUuid(locationId) || !isUuid(body.areaId) || !Array.isArray(body.entries) || body.entries.length > 2000) {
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
    const recount = await asUser(user.id, (q) => findCountGaps(q, locationId, body.areaId as string, entries));
    return NextResponse.json({ ok: true, recount });
  } catch {
    return NextResponse.json({ ok: true, recount: [] }); // never block a count because the check failed
  }
}
