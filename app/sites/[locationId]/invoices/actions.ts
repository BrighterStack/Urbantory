"use server";

import { redirect } from "next/navigation";
import {
  deleteInvoiceLine,
  keepPossibleDuplicate,
  postInvoice,
  rejectInvoice,
  resolveAlert,
  saveInvoiceHeader,
  saveInvoiceLine,
  setCreditStatus,
  addCredit,
  addProductFromLine,
  attachInvoiceFile,
} from "@/lib/invoices/data";
import { UserError } from "@/lib/data";
import { clearUploads, removeUpload } from "@/lib/invoices/batch";
import { MAX_READABLE_BYTES, readableType } from "@/lib/upload";
import { act, num, siteIdFrom, text, withNotice } from "@/lib/site";

function where(form: FormData) {
  const locationId = siteIdFrom(form);
  const invoiceId = text(form, "invoiceId");
  return { locationId, invoiceId, path: `/sites/${locationId}/invoices/${invoiceId}` };
}

const STATUS_MESSAGE: Record<string, string> = {
  held: "Saved. There is still something to fix.",
  ready: "Saved. All checks passed.",
  posted: "All checks passed. The invoice was posted.",
  duplicate: "Saved. This looks like an invoice you already have.",
};

export async function saveHeaderAction(form: FormData) {
  const { locationId, invoiceId, path } = where(form);
  const status = await act(locationId, path, (q) =>
    saveInvoiceHeader(q, locationId, invoiceId, {
      supplierId: text(form, "supplierId") || null,
      invoiceNumber: text(form, "invoiceNumber"),
      invoiceDate: text(form, "invoiceDate") || null,
      total: num(form, "total"),
      receiptId: text(form, "receiptId") || null,
    }),
  );
  redirect(withNotice(path, "ok", STATUS_MESSAGE[status ?? ""] ?? "Saved."));
}

export async function saveLineAction(form: FormData) {
  const { locationId, invoiceId, path } = where(form);
  const lineId = text(form, "lineId") || null;
  const status = await act(locationId, path, (q) =>
    form.get("delete") != null && lineId
      ? deleteInvoiceLine(q, locationId, invoiceId, lineId)
      : saveInvoiceLine(q, locationId, invoiceId, {
          id: lineId,
          lineType: text(form, "lineType"),
          code: text(form, "code"),
          description: text(form, "description"),
          qty: num(form, "qty"),
          unit: text(form, "unit"),
          unitPrice: num(form, "unitPrice"),
          lineTotal: num(form, "lineTotal"),
          supplierItemId: text(form, "supplierItemId") || null,
        }),
  );
  redirect(withNotice(path, "ok", STATUS_MESSAGE[status ?? ""] ?? "Saved."));
}

export async function clearUploadsAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/invoices`;
  const id = text(form, "uploadId");
  await act(locationId, path, (q) => (id ? removeUpload(q, locationId, id) : clearUploads(q, locationId)));
  redirect(path);
}

export async function postInvoiceAction(form: FormData) {
  const { locationId, invoiceId, path } = where(form);
  await act(locationId, path, (q) => postInvoice(q, locationId, invoiceId));
  redirect(withNotice(path, "ok", "Invoice posted. Prices are updated."));
}

export async function rejectInvoiceAction(form: FormData) {
  const { locationId, invoiceId, path } = where(form);
  const done = await act(locationId, path, (q) => rejectInvoice(q, locationId, invoiceId));
  redirect(withNotice(`/sites/${locationId}/invoices`, done ? "ok" : "error", done ? "Invoice rejected." : "This invoice cannot be rejected."));
}

export async function keepDuplicateAction(form: FormData) {
  const { locationId, invoiceId, path } = where(form);
  const status = await act(locationId, path, (q) => keepPossibleDuplicate(q, locationId, invoiceId));
  redirect(withNotice(path, "ok", STATUS_MESSAGE[status ?? ""] ?? "Saved."));
}

export async function setCreditStatusAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/credits`;
  const done = await act(locationId, path, (q) => setCreditStatus(q, locationId, text(form, "creditId"), text(form, "status")));
  redirect(withNotice(path, done ? "ok" : "error", done ? "Saved." : "Only a buyer, manager or admin can change credits."));
}

export async function resolveAlertAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/alerts`;
  const done = await act(locationId, path, (q) => resolveAlert(q, locationId, text(form, "alertId")));
  redirect(withNotice(path, done ? "ok" : "error", done ? "Marked as dealt with." : "Only a buyer, manager or admin can do that."));
}

export async function addCreditAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/credits`;
  await act(locationId, path, (q) =>
    addCredit(q, locationId, {
      supplierId: text(form, "supplierId"),
      reason: text(form, "reason"),
      amount: num(form, "amount"),
      qty: num(form, "qty"),
      note: text(form, "note"),
    }),
  );
  redirect(withNotice(path, "ok", "Credit added."));
}

export async function addProductFromLineAction(form: FormData) {
  const { locationId, invoiceId, path } = where(form);
  const status = await act(locationId, path, (q) =>
    addProductFromLine(q, locationId, invoiceId, text(form, "lineId"), {
      itemId: text(form, "itemId") || null,
      name: text(form, "name"),
      costGroup: text(form, "costGroup"),
      unit: text(form, "unit"),
      unitsPerPack: num(form, "unitsPerPack"),
    }),
  );
  redirect(withNotice(path, "ok", `Added to the catalog. ${STATUS_MESSAGE[status ?? ""] ?? ""}`.trim()));
}

/** Keep the supplier's PDF, or a photo of the paper invoice, with an invoice that was typed in. */
export async function attachInvoiceFileAction(form: FormData) {
  const { locationId, invoiceId, path } = where(form);
  const file = form.get("file");
  await act(locationId, path, async (q) => {
    if (!(file instanceof File) || file.size === 0) throw new UserError("Choose a PDF or a photo first.");
    if (file.size > MAX_READABLE_BYTES) throw new UserError("That file is too big (9 MB at most).");
    const bytes = Buffer.from(await file.arrayBuffer());
    const contentType = readableType(file.type, bytes);
    if (!contentType) throw new UserError("That file could not be used. Choose a PDF, or take a photo of the invoice.");
    await attachInvoiceFile(q, locationId, invoiceId, { name: file.name, contentType, bytes });
  });
  redirect(withNotice(path, "ok", "Saved with the invoice."));
}
