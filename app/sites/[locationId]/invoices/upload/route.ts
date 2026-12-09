import { NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/rules";
import { getCurrentUser } from "@/lib/auth/session";
import { isUuid } from "@/lib/data";
import { asUser, can, getSite } from "@/lib/db";
import { createInvoice } from "@/lib/invoices/data";
import { READABLE_TYPES, readInvoice, readerConfigured, type ReadableType } from "@/lib/invoices/read";
import { withNotice } from "@/lib/site";

const MAX_BYTES = 9 * 1024 * 1024;

function looksLike(bytes: Buffer, type: ReadableType): boolean {
  const head = bytes.subarray(0, 12);
  if (type === "application/pdf") return head.subarray(0, 5).toString("latin1") === "%PDF-";
  if (type === "image/jpeg") return head[0] === 0xff && head[1] === 0xd8;
  if (type === "image/png") return head.subarray(1, 4).toString("latin1") === "PNG";
  return head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP";
}

/** Upload an invoice (PDF or photo), or start an empty one to type in. */
export async function POST(request: Request, { params }: { params: Promise<{ locationId: string }> }) {
  const { locationId } = await params;
  const back = (path: string) => NextResponse.redirect(new URL(path, request.url), { status: 303 });
  const list = `/sites/${locationId}/invoices`;

  if (!isSameOrigin(request.headers)) return NextResponse.json({ error: "Request refused." }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return back("/login");
  if (!isUuid(locationId)) return back("/");

  const site = await asUser(user.id, (q) => getSite(q, locationId));
  if (!site) return back("/");
  if (!can(site, "buyer", "manager", "admin")) return back(withNotice(list, "error", "Only a buyer, manager or admin can add invoices."));

  let file: File | null = null;
  try {
    const value = (await request.formData()).get("file");
    if (value instanceof File && value.size > 0) file = value;
  } catch {
    return back(withNotice(list, "error", "That upload could not be read. Try again."));
  }

  let stored: { name: string; contentType: string; bytes: Buffer } | null = null;
  let read = null;
  if (file) {
    if (file.size > MAX_BYTES) return back(withNotice(list, "error", "That file is too big (9 MB at most)."));
    const type = READABLE_TYPES.find((t) => t === file.type);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!type || !looksLike(bytes, type)) return back(withNotice(list, "error", "Upload a PDF, or a JPG or PNG photo."));
    stored = { name: file.name, contentType: type, bytes };
    read = await readInvoice(bytes, type);
    if (read && !read.is_invoice) return back(withNotice(list, "error", "That does not look like an invoice."));
  }

  try {
    const id = await asUser(user.id, (q) => createInvoice(q, locationId, { read, file: stored }));
    const message = read
      ? "Invoice read. Check it below."
      : file && readerConfigured()
        ? "The invoice could not be read automatically. Type in what it says."
        : file
          ? "Automatic reading is not switched on yet. Type in what the invoice says."
          : "Type in what the invoice says.";
    return back(withNotice(`${list}/${id}`, read ? "ok" : "error", message));
  } catch (err) {
    console.error("Invoice upload failed:", err instanceof Error ? err.message : "unknown");
    return back(withNotice(list, "error", "That didn't work. Please try again."));
  }
}
