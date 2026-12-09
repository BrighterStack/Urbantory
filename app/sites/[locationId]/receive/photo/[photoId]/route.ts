import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { getReceiptPhoto, isUuid } from "@/lib/data";
import { asUser } from "@/lib/db";

/** A photo taken at the door. Read as the signed-in person, so only people at this site get it. */
export async function GET(_request: Request, { params }: { params: Promise<{ locationId: string; photoId: string }> }) {
  const { locationId, photoId } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(locationId)) return new NextResponse("Not found", { status: 404 });
  const photo = await asUser(user.id, (q) => getReceiptPhoto(q, locationId, photoId));
  if (!photo) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(photo.bytes), {
    headers: {
      "Content-Type": photo.contentType,
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
