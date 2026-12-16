import { after, NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/rules";
import { getCurrentUser } from "@/lib/auth/session";
import { UserError, isUuid } from "@/lib/data";
import { asUser, can, getSite } from "@/lib/db";
import { processUploads, queueUpload } from "@/lib/invoices/batch";
import { MAX_READABLE_BYTES, readableType } from "@/lib/upload";

/** One file of a batch. It is kept and answered straight away; the server reads it afterwards. */
export async function POST(request: Request, { params }: { params: Promise<{ locationId: string }> }) {
  const { locationId } = await params;
  const no = (error: string, status: number) => NextResponse.json({ error }, { status });
  if (!isSameOrigin(request.headers)) return no("Request refused.", 403);
  const user = await getCurrentUser();
  if (!user) return no("You are signed out. Sign in and try again.", 401);
  const site = isUuid(locationId) ? await asUser(user.id, (q) => getSite(q, locationId)) : null;
  if (!site || !can(site, "buyer", "manager", "admin")) return no("Only a buyer, manager or admin can add invoices.", 403);

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return no("The upload was cut off. Try it again.", 400);
  }
  if (!(file instanceof File) || file.size === 0) return no("The file is empty.", 400);
  if (file.size > MAX_READABLE_BYTES) return no("The file is too big (9 MB at most).", 413);
  const bytes = Buffer.from(await file.arrayBuffer());
  const contentType = readableType(file.type, bytes);
  if (!contentType) return no("Not a PDF or a photo.", 415);

  const { name } = file;
  try {
    await asUser(user.id, (q) => queueUpload(q, locationId, { name, contentType, bytes }));
  } catch (err) {
    if (err instanceof UserError) return no(err.message, 429);
    console.error("Batch upload failed:", err instanceof Error ? err.message : "unknown");
    return no("That didn't work. Try it again.", 500);
  }
  after(processUploads);
  return NextResponse.json({ ok: true });
}
