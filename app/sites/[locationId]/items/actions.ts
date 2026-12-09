"use server";

import { redirect } from "next/navigation";
import { COST_GROUPS, saveItem, saveSupplierItem, type CostGroup, type ItemUnit } from "@/lib/data";
import { act, checked, num, siteIdFrom, text, withNotice } from "@/lib/site";

export async function saveItemAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const id = text(form, "id") || null;
  const base = `/sites/${locationId}/items`;

  // Unit 1 is the base unit. Units 2-4 are optional, each with how many base units it holds.
  const units: ItemUnit[] = [{ unit: text(form, "unit1"), factor: 1 }];
  for (const n of [2, 3, 4]) {
    const unit = text(form, `unit${n}`);
    if (unit) units.push({ unit, factor: num(form, `factor${n}`) ?? 0 });
  }
  const costGroup = text(form, "costGroup") as CostGroup;

  const savedId = await act(locationId, `${base}/${id ?? "new"}`, (q) =>
    saveItem(q, locationId, {
      id,
      name: text(form, "name"),
      costGroup: COST_GROUPS.includes(costGroup) ? costGroup : ("" as CostGroup),
      category: text(form, "category"),
      par: num(form, "par"),
      min: num(form, "min"),
      priceJumpPct: num(form, "priceJumpPct"),
      isCatchWeight: checked(form, "isCatchWeight"),
      requiresTemperature: checked(form, "requiresTemperature"),
      reviewed: checked(form, "reviewed"),
      active: id ? checked(form, "active") : true,
      units,
      areaIds: form.getAll("areaIds").map(String),
    }),
  );
  if (!savedId) redirect(withNotice(base, "error", "Only a buyer, manager or admin can change items."));
  redirect(withNotice(`${base}/${savedId}`, "ok", "Item saved."));
}

export async function saveSupplierItemAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const itemId = text(form, "itemId");
  const path = `/sites/${locationId}/items/${itemId}`;
  const pricedBy = text(form, "pricedBy") === "weight" ? "weight" : "pack";
  const id = text(form, "id") || null;

  const savedId = await act(locationId, path, (q) =>
    saveSupplierItem(q, locationId, {
      id,
      itemId,
      supplierId: text(form, "supplierId"),
      code: text(form, "code"),
      description: text(form, "description"),
      packDescription: text(form, "packDescription"),
      unitsPerPack: num(form, "unitsPerPack") ?? 0,
      pricedBy,
      price: num(form, "price"),
      active: id ? checked(form, "active") : true,
    }),
  );
  redirect(
    withNotice(path, savedId ? "ok" : "error", savedId ? "Saved." : "Only a buyer, manager or admin can change this."),
  );
}
