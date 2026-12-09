"use server";

import { redirect } from "next/navigation";
import { approveOrder, cancelOrder, createOrder, markOrderSent, updateOrderLines } from "@/lib/data";
import { createOrdersFromSheet } from "@/lib/order-plan";
import { act, siteIdFrom, text, withNotice } from "@/lib/site";

export async function createOrderAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const supplierId = text(form, "supplierId");
  const base = `/sites/${locationId}/orders`;

  // Quantity fields are named "qty|<supplier item id>", in packs.
  const lines: { supplierItemId: string; qty: number }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("qty|") || typeof value !== "string") continue;
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) lines.push({ supplierItemId: name.slice(4), qty: n });
  }

  const order = await act(locationId, `${base}/new/${supplierId}`, (q) =>
    createOrder(q, locationId, {
      supplierId,
      lines,
      expectedDate: text(form, "expectedDate") || null,
      notes: text(form, "notes"),
    }),
  );
  redirect(
    withNotice(
      `${base}/${order.id}`,
      "ok",
      order.status === "pending_approval" ? "Order created. It is waiting for a manager to approve it." : "Order created. Send it to the supplier below.",
    ),
  );
}

async function change(form: FormData, okMessage: string, failMessage: string, fn: Parameters<typeof act<boolean>>[2]) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/orders/${text(form, "orderId")}`;
  const done = await act(locationId, path, fn);
  redirect(withNotice(path, done ? "ok" : "error", done ? okMessage : failMessage));
}

export async function approveOrderAction(form: FormData) {
  const locationId = siteIdFrom(form);
  await change(form, "Order approved.", "Only a manager or admin can approve this order.", (q) =>
    approveOrder(q, locationId, text(form, "orderId")),
  );
}

export async function markSentAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const via = text(form, "via") === "sms" ? "sms" : "email";
  await change(form, "Marked as sent.", "This order cannot be marked as sent.", (q) =>
    markOrderSent(q, locationId, text(form, "orderId"), via),
  );
}

export async function cancelOrderAction(form: FormData) {
  const locationId = siteIdFrom(form);
  await change(form, "Order cancelled.", "This order cannot be cancelled.", (q) =>
    cancelOrder(q, locationId, text(form, "orderId")),
  );
}

export async function updateOrderAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const orderId = text(form, "orderId");
  const path = `/sites/${locationId}/orders/${orderId}`;
  const lines: { lineId: string; qty: number }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("line|") || typeof value !== "string" || value.trim() === "") continue;
    lines.push({ lineId: name.slice(5), qty: Number(value) });
  }
  const status = await act(locationId, path, (q) => updateOrderLines(q, locationId, orderId, lines));
  redirect(withNotice(path, "ok", status === "pending_approval" ? "Order changed. It needs a manager's approval." : "Order changed."));
}

export async function createOrdersAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const base = `/sites/${locationId}/orders`;
  const lines: { supplierItemId: string; qty: number }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("qty|") || typeof value !== "string") continue;
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) lines.push({ supplierItemId: name.slice(4), qty: n });
  }
  const made = await act(locationId, `${base}/new`, (q) => createOrdersFromSheet(q, locationId, lines));
  const names = made.map((o) => o.supplierName).join(", ");
  const waiting = made.some((o) => o.status === "pending_approval");
  if (made.length === 1) {
    redirect(withNotice(`${base}/${made[0].id}`, "ok", waiting ? "Order created. It is waiting for a manager to approve it." : "Order created. Send it to the supplier below."));
  }
  redirect(withNotice(base, "ok", `${made.length} orders created: ${names}. ${waiting ? "They are waiting for a manager to approve them." : "Open each one to send it."}`));
}
