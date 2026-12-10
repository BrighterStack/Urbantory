"use server";

import { redirect } from "next/navigation";
import { confirmSupplierOrder, isUuid } from "@/lib/data";
import { asServer } from "@/lib/db";

/** The supplier presses Confirm on their order link. The long random token in the link is the key. */
export async function confirmOrderAction(form: FormData) {
  const token = String(form.get("token") ?? "");
  if (!isUuid(token)) redirect("/login");
  await asServer((q) => confirmSupplierOrder(q, token));
  redirect(`/o/${token}`);
}
