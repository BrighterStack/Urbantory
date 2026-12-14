"use server";

import { redirect } from "next/navigation";
import { PHOTO_TYPES, PROBLEMS, isPhoto, isUuid, submitReceipt, type Problem, type ReceiptPhotoInput, type ReceiveLineInput } from "@/lib/data";
import { act, num, siteIdFrom, text, withNotice } from "@/lib/site";

export async function submitReceiptAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const supplierId = text(form, "supplierId");
  const orderId = text(form, "orderId") || null;
  const base = `/sites/${locationId}/receive`;
  const backTo = orderId ? `${base}/order/${orderId}` : `${base}/supplier/${supplierId}`;

  // Each line's fields share a key: "si|<key>" holds its supplier item, "recv|<key>" the amount, and so on.
  const lines: ReceiveLineInput[] = [];
  const photos: ReceiptPhotoInput[] = [];
  const addPhoto = async (field: string, lineKey: string | null) => {
    const file = form.get(field);
    if (!(file instanceof File) || file.size === 0) return;
    // Go by what the file really is: phones do not always say, or say it wrong.
    const bytes = Buffer.from(await file.arrayBuffer());
    photos.push({ lineKey, contentType: PHOTO_TYPES.find((t) => isPhoto(bytes, t)) ?? "", bytes });
  };
  await addPhoto("paperwork", null);
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("si|") || typeof value !== "string" || !isUuid(value)) continue;
    const key = name.slice(3);
    const problem = text(form, `prob|${key}`) as Problem;
    const orderLineId = text(form, `ol|${key}`);
    lines.push({
      supplierItemId: value,
      orderLineId: isUuid(orderLineId) ? orderLineId : null,
      qtyReceived: num(form, `recv|${key}`),
      weightLb: num(form, `wt|${key}`),
      temperatureF: num(form, `temp|${key}`),
      problem: PROBLEMS.includes(problem) ? problem : null,
      note: text(form, `note|${key}`),
    });
    await addPhoto(`photo|${key}`, key);
  }

  await act(locationId, backTo, (q, user) =>
    submitReceipt(q, locationId, { supplierId, orderId, userId: user.id, receiverName: text(form, "receiverName"), lines, photos, clientId: text(form, "clientId") || null }),
  );
  redirect(withNotice(base, "ok", "Delivery received. Stock has been updated."));
}
