"use server";

import { redirect } from "next/navigation";
import { isUuid } from "@/lib/data";
import { asServer } from "@/lib/db";
import { answerPriceCheck } from "@/lib/price-check";

/** The supplier answers a price check. The long random token in the link is the key. */
export async function answerPriceCheckAction(form: FormData) {
  const token = String(form.get("token") ?? "");
  if (!isUuid(token)) redirect("/login");
  const prices: Record<string, number> = {};
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("price|") || typeof value !== "string" || !value.trim()) continue;
    const n = Number(value);
    if (Number.isFinite(n)) prices[name.slice(6)] = n;
  }
  const note = form.get("note");
  await asServer((q) => answerPriceCheck(q, token, { noChange: form.get("answer") === "none", prices, note: typeof note === "string" ? note : "" }));
  redirect(`/p/${token}`);
}
