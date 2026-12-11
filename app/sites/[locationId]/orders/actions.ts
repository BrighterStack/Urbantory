"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { approveOrder, cancelOrder, createOrder, editOrder, getOrder, markOrderSent } from "@/lib/data";
import { can, getSite } from "@/lib/db";
import { emailConfigured, isEmail, sendEmail } from "@/lib/email";
import { orderLink, orderText } from "@/lib/order-message";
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

/**
 * The app emails the order to the supplier and marks it sent. The order is read as the signed-in
 * person (so the database decides whether they may see it), and only an approved order goes out.
 */
export async function sendOrderEmailAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const orderId = text(form, "orderId");
  const path = `/sites/${locationId}/orders/${orderId}`;
  const fail = (message: string): never => redirect(withNotice(path, "error", message));
  if (!(await emailConfigured())) fail("Email sending is not set up yet. Use your own email app below.");

  const found = await act(locationId, path, async (q, user) => {
    const site = await getSite(q, locationId);
    if (!site || !can(site, "buyer", "manager", "admin")) return null;
    return { site, order: await getOrder(q, locationId, orderId), replyTo: user.email };
  });
  if (!found?.order) return fail("Only a buyer, manager or admin can send this order.");
  const { site, order, replyTo } = found;
  if (site.isDemo) fail("Demo orders are not really sent.");
  if (order.status !== "approved") fail("This order cannot be sent. It may already have been sent, or it still needs approval.");
  if (!isEmail(order.supplierEmail)) return fail("This supplier has no email address on file. Add one under Suppliers.");

  let messageId = "";
  try {
    messageId = await sendEmail({
      to: order.supplierEmail,
      subject: `Order from ${site.name}`,
      text: orderText(site.name, order, orderLink(await headers(), order.trackingToken)),
      replyTo,
      fromName: site.name,
      // The same order is never emailed twice by a double tap.
      idempotencyKey: `order-${order.id}`,
    });
  } catch {
    fail("The email could not be sent. Try again, or use your own email app below.");
  }
  const done = await act(locationId, path, (q) => markOrderSent(q, locationId, orderId, "email", messageId || null));
  redirect(withNotice(path, done ? "ok" : "error", done ? `Sent to ${order.supplierEmail}.` : "The email went out, but the order could not be marked as sent. Mark it below."));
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
  const add: { supplierItemId: string; qty: number }[] = [];
  for (const [name, value] of form.entries()) {
    if (typeof value !== "string" || value.trim() === "") continue;
    if (name.startsWith("line|")) lines.push({ lineId: name.slice(5), qty: Number(value) });
    if (name.startsWith("add|")) add.push({ supplierItemId: name.slice(4), qty: Number(value) });
  }
  const status = await act(locationId, path, (q) =>
    editOrder(q, locationId, orderId, { lines, add, expectedDate: form.has("expectedDate") ? text(form, "expectedDate") : undefined, notes: form.has("notes") ? text(form, "notes") : undefined }),
  );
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
