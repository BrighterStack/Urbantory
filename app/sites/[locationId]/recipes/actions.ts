"use server";

import { redirect } from "next/navigation";
import { addRecipeLine, removeRecipeLine, saveRecipe, saveSalesDay } from "@/lib/recipes/data";
import { act, checked, num, siteIdFrom, text, withNotice } from "@/lib/site";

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
    addRecipeLine(q, locationId, recipeId, { source: text(form, "source"), qty: num(form, "qty"), unit: text(form, "unit") }),
  );
  redirect(withNotice(path, "ok", "Added."));
}

export async function removeRecipeLineAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const recipeId = text(form, "recipeId");
  const path = `/sites/${locationId}/recipes/${recipeId}`;
  const done = await act(locationId, path, (q) => removeRecipeLine(q, locationId, recipeId, text(form, "lineId")));
  redirect(withNotice(path, done ? "ok" : "error", done ? "Removed." : DENIED));
}

export async function saveSalesDayAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const path = `/sites/${locationId}/food-cost`;
  await act(locationId, path, (q) => saveSalesDay(q, locationId, text(form, "date"), num(form, "netSales")));
  redirect(withNotice(path, "ok", "Sales saved."));
}
