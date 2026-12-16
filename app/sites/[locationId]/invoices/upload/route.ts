import { after, NextResponse } from "next/server";
import { isSameOrigin } from "@/lib/auth/rules";
import { getCurrentUser } from "@/lib/auth/session";
import { UserError, isUuid } from "@/lib/data";
import { asUser, can, getSite } from "@/lib/db";
import { MAX_BATCH, processUploads, queueUpload } from "@/lib/invoices/batch";
import { createInvoice } from "@/lib/invoices/data";
import { readInvoice, readerConfigured } from "@/lib/invoices/read";
import { MAX_READABLE_BYTES, readableType } from "@/lib/upload";
import { withNotice } from "@/lib/site";
import { claimRead } from "@/lib/read-cap";

/** Upload an invoice (PDF or photo), or start an empty one to type in. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ locationId: string }> },
) {
  const { locationId } = await params;
  // A path, not a full address: behind the host's proxy this server does not reliably know its
  // own public address, and the browser fills it in correctly.
  const back = (path: string) =>
    new NextResponse(null, { status: 303, headers: { Location: path } });
  const list = `/sites/${locationId}/invoices`;

  if (!isSameOrigin(request.headers))
    return NextResponse.json({ error: "Request refused." }, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return back("/login");
  if (!isUuid(locationId)) return back("/");

  const site = await asUser(user.id, (q) => getSite(q, locationId));
  if (!site) return back("/");
  if (!can(site, "buyer", "manager", "admin"))
    return back(
      withNotice(
        list,
        "error",
        "Only a buyer, manager or admin can add invoices.",
      ),
    );

  let files: File[] = [];
  try {
    files = (await request.formData()).getAll("file").filter((v): v is File => v instanceof File && v.size > 0);
  } catch {
    return back(
      withNotice(list, "error", "That upload could not be read. Try again."),
    );
  }

  // Several files normally go to /batch, one by one. They all arrive here together when the page's
  // script was not ready yet (a slow connection): keep every one of them, never just the first.
  if (files.length > 1) {
    if (files.length > MAX_BATCH) return back(withNotice(list, "error", `${MAX_BATCH} files at most in one go. None were added.`));
    const refused: string[] = [];
    for (const f of files) {
      const bytes = f.size <= MAX_READABLE_BYTES ? Buffer.from(await f.arrayBuffer()) : null;
      const contentType = bytes && readableType(f.type, bytes);
      try {
        if (!bytes || !contentType) throw new UserError("not usable");
        await asUser(user.id, (q) => queueUpload(q, locationId, { name: f.name, contentType, bytes }));
      } catch (err) {
        if (!(err instanceof UserError)) console.error("Batch upload failed:", err instanceof Error ? err.message : "unknown");
        refused.push(f.name.slice(0, 60));
      }
    }
    after(processUploads);
    const sent = files.length - refused.length;
    return back(
      refused.length
        ? withNotice(list, "error", `${sent} of ${files.length} files added. Not added: ${refused.slice(0, 4).join(", ")}${refused.length > 4 ? ` and ${refused.length - 4} more` : ""}.`)
        : withNotice(list, "ok", `${sent} invoices sent. They are read one after another; you can leave this page.`),
    );
  }
  const file = files[0] ?? null;

  let stored: { name: string; contentType: string; bytes: Buffer } | null =
    null;
  let read = null;
  let capped = false;
  if (file) {
    if (file.size > MAX_READABLE_BYTES)
      return back(
        withNotice(list, "error", "That file is too big (9 MB at most)."),
      );
    const bytes = Buffer.from(await file.arrayBuffer());
    const type = readableType(file.type, bytes);
    if (!type)
      return back(
        withNotice(list, "error", "That file could not be used. Upload a PDF, or take a photo of the invoice."),
      );
    stored = { name: file.name, contentType: type, bytes };
    // Demo locations do not use the paid reader: the file is kept and the invoice is typed in.
    if (!site.isDemo && readerConfigured()) {
      // Each location has a daily allowance of paid reads; past it the file is kept and typed in.
      capped = !(await asUser(user.id, (q) =>
        claimRead(q, locationId, "invoice"),
      ));
      if (!capped) read = await readInvoice(bytes, type);
    }
    if (read && !read.is_invoice)
      return back(
        withNotice(list, "error", "That does not look like an invoice."),
      );
  }

  try {
    const id = await asUser(user.id, (q) =>
      createInvoice(q, locationId, { read, file: stored }),
    );
    const message = read
      ? "Invoice read. Check it below."
      : capped
        ? "Today's limit for automatic reading has been reached. Type in what the invoice says."
        : file && readerConfigured()
          ? "The invoice could not be read automatically. Type in what it says."
          : file
            ? "Automatic reading is not switched on yet. Type in what the invoice says."
            : "Type in what the invoice says.";
    return back(withNotice(`${list}/${id}`, read ? "ok" : "error", message));
  } catch (err) {
    console.error(
      "Invoice upload failed:",
      err instanceof Error ? err.message : "unknown",
    );
    return back(
      withNotice(list, "error", "That didn't work. Please try again."),
    );
  }
}
