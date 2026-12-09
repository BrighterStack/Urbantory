import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { isUuid } from "@/lib/data";
import { asUser } from "@/lib/db";
import { getInvoiceFile } from "@/lib/invoices/data";

/** The original PDF or photo. Read as the signed-in person, so only buyers and managers of this site get it. */
export async function GET(_request: Request, { params }: { params: Promise<{ locationId: string; invoiceId: string }> }) {
  const { locationId, invoiceId } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(locationId)) return new NextResponse("Not found", { status: 404 });
  const file = await asUser(user.id, (q) => getInvoiceFile(q, locationId, invoiceId));
  if (!file) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
