"use server";

import { redirect } from "next/navigation";
import { addRecipeLine, removeRecipeLine, saveRecipe, updateRecipeLine } from "@/lib/recipes/data";
import { asServer, can, getSite } from "@/lib/db";
import { act, checked, num, siteIdFrom, text, withNotice } from "@/lib/site";
import { ToastError, applyToastPrices, getToastStatus, linkRecipeToToast, liveToast, syncToastMenu, toastAccess } from "@/lib/toast";

const DENIED = "Only a manager or admin can change recipes.";

export async function saveRecipeAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const id = text(form, "id") || null;
  const base = `/sites/${locationId}/recipes`;
  const savedId = await act(locationId, `${base}/${id ?? "new"}`, (q) =>
    saveRecipe(q, locationId, {
      id,
      name: text(form, "name"),
      isSubRecipe: checked(form, "isSubRecipe"),
      yieldQty: num(form, "yieldQty"),
      yieldUnit: text(form, "yieldUnit"),
      menuPrice: num(form, "menuPrice"),
      targetType: text(form, "targetType") === "amount" ? "amount" : "pct",
      targetValue: num(form, "targetValue"),
      active: id ? checked(form, "active") : true,
    }),
  );
  if (!savedId) redirect(withNotice(base, "error", DENIED));
  redirect(withNotice(`${base}/${savedId}`, "ok", "Recipe saved."));
}

export async function addRecipeLineAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const recipeId = text(form, "recipeId");
  const path = `/sites/${locationId}/recipes/${recipeId}`;
  await act(locationId, path, (q) =>
    addRecipeLine(q, locationId, recipeId, { source: text(form, "source"), qty: num(form, "qty"), unit: text(form, "unit"), wastePct: num(form, "wastePct") }),
  );
  redirect(withNotice(path, "ok", "Added."));
}

export async function updateRecipeLineAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const recipeId = text(form, "recipeId");
  const path = `/sites/${locationId}/recipes/${recipeId}`;
  const done = await act(locationId, path, (q) => updateRecipeLine(q, locationId, recipeId, text(form, "lineId"), { qty: num(form, "qty"), wastePct: num(form, "wastePct") }));
  redirect(withNotice(path, done ? "ok" : "error", done ? "Saved." : DENIED));
}

export async function removeRecipeLineAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const recipeId = text(form, "recipeId");
  const path = `/sites/${locationId}/recipes/${recipeId}`;
  const done = await act(locationId, path, (q) => removeRecipeLine(q, locationId, recipeId, text(form, "lineId")));
  redirect(withNotice(path, done ? "ok" : "error", done ? "Removed." : DENIED));
}

/** A manager pulls this site's menu from Toast now, instead of waiting for the hourly job. */
export async function refreshToastAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const page = `/sites/${locationId}/recipes/toast`;
  // Checked as the signed-in person; the pull itself is the server's job (people cannot write the Toast menu).
  const found = await act(locationId, page, async (q) => {
    const site = await getSite(q, locationId);
    return site && can(site, "manager", "admin") && !site.isDemo ? await getToastStatus(q, locationId) : null;
  });
  if (!found) redirect(withNotice(page, "error", "Only a manager or admin can pull the menu from Toast."));
  if (!found.restaurantGuid) redirect(withNotice(page, "error", "This location has no Toast restaurant ID yet. An admin sets it under Manage."));
  const access = await toastAccess();
  if (!access) redirect(withNotice(page, "error", "Toast is not connected yet. A group admin adds the Toast keys under Connections."));
  let message: string;
  let ok = true;
  try {
    const r = await asServer((q) => syncToastMenu(q, locationId, found.restaurantGuid!, liveToast(access), true));
    message = `Pulled ${r.items} items and ${r.modifiers} modifiers from Toast. ${r.pricesUpdated} recipe price${r.pricesUpdated === 1 ? "" : "s"} updated.`;
  } catch (err) {
    ok = false;
    message = err instanceof ToastError ? err.message : "Toast could not be reached. Try again in a few minutes.";
  }
  redirect(withNotice(page, ok ? "ok" : "error", message));
}

/** Ties a recipe to the Toast item or modifier it is sold as (or unties it), and takes Toast's price. */
export async function linkToastAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const recipeId = text(form, "recipeId");
  const page = `/sites/${locationId}/recipes/${recipeId}`;
  const toastId = text(form, "toastMenuItemId") || null;
  const done = await act(locationId, page, async (q) => {
    const site = await getSite(q, locationId);
    if (!site || !can(site, "manager", "admin")) return false;
    const linked = await linkRecipeToToast(q, locationId, recipeId, toastId);
    if (linked && toastId) await applyToastPrices(q, locationId, recipeId);
    return linked;
  });
  redirect(withNotice(page, done ? "ok" : "error", done ? (toastId ? "Tied to Toast. The menu price now follows Toast." : "No longer tied to Toast.") : DENIED));
}
