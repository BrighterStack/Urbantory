"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { parseCatalogImport } from "@/lib/catalog/import";
import { fromMarketMan, fromSpreadsheet, sortMarketManFile, type MarketManFiles } from "@/lib/catalog/wizard";
import {
  ITEM_FILTERS,
  createImport,
  discardImport,
  finishImport,
  includeMatchingItems,
  saveKinds,
  saveStagedItems,
  saveStagedProducts,
  saveStagedSuppliers,
  type ItemFilter,
  type ItemQuery,
  type WizardStep,
} from "@/lib/catalog/wizard-data";
import { UserError, isUuid } from "@/lib/data";
import { act, checked, num, siteIdFrom, text, withNotice } from "@/lib/site";

const MAX_FILE_BYTES = 6_000_000;

function wizard(form: FormData) {
  const locationId = siteIdFrom(form);
  const importId = text(form, "importId");
  if (!isUuid(importId)) redirect(`/sites/${locationId}/items/import`);
  const base = `/sites/${locationId}/items/import/${importId}`;
  return { locationId, importId, base, step: (s: WizardStep, extra = "") => `${base}?step=${s}${extra}` };
}
const ids = (form: FormData) => form.getAll("ids").map(String).filter(isUuid).slice(0, 200);

/** Takes the files, holds them for checking, and opens the first step. Nothing reaches the catalog. */
export async function startWizardAction(form: FormData) {
  const locationId = siteIdFrom(form);
  const back = `/sites/${locationId}/items/import`;
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  const importId = await act(locationId, back, async (q) => {
    if (files.length === 0) throw new UserError("Choose the files to bring in.");
    if (files.length > 6 || files.some((f) => f.size > MAX_FILE_BYTES)) throw new UserError("Those files are too big, or there are too many of them.");
    const marketman: MarketManFiles = {};
    let sheet: string | null = null;
    for (const f of files) {
      const content = (await f.text()).replace(/^﻿/, "");
      const start = content.trimStart()[0];
      if (start === "{" || start === "[") {
        let json: unknown;
        try {
          json = JSON.parse(content);
        } catch {
          throw new UserError(`"${f.name}" could not be read.`);
        }
        if (!sortMarketManFile(json, marketman)) throw new UserError(`"${f.name}" is not one of the MarketMan files (items, prices, vendors, storage).`);
      } else sheet = content;
    }
    if (marketman.items || marketman.prices || marketman.vendors || marketman.storage) {
      const staged = fromMarketMan(marketman);
      if (staged.rows.length === 0) throw new UserError(staged.problems[0] ?? "Nothing in those files could be used.");
      return createImport(q, locationId, "marketman", staged);
    }
    const parsed = parseCatalogImport(sheet ?? "", 6000);
    if (parsed.rows.length === 0) throw new UserError(parsed.problems[0]?.message ?? "No rows in that spreadsheet could be used.");
    return createImport(q, locationId, "spreadsheet", fromSpreadsheet(parsed.rows));
  });
  redirect(withNotice(`${back}/${importId}?step=suppliers`, "ok", "Uploaded. Nothing is in the catalog yet: check each step, then import at the end."));
}

export async function saveSuppliersAction(form: FormData) {
  const w = wizard(form);
  await act(w.locationId, w.step("suppliers"), (q) =>
    saveStagedSuppliers(
      q,
      w.locationId,
      w.importId,
      ids(form).map((id) => {
        const method = text(form, `method.${id}`);
        return {
          id,
          include: checked(form, `include.${id}`),
          name: text(form, `name.${id}`),
          email: text(form, `email.${id}`) || null,
          phone: text(form, `phone.${id}`) || null,
          orderMethod: method === "email" || method === "sms" ? method : null,
          orderDays: form.getAll(`days.${id}`).map(Number),
          cutoffTime: text(form, `cutoff.${id}`) || null,
          minimumOrder: num(form, `minimum.${id}`),
        };
      }),
    ),
  );
  redirect(withNotice(w.step("kinds"), "ok", "Suppliers saved."));
}

export async function saveKindsAction(form: FormData) {
  const w = wizard(form);
  await act(w.locationId, w.step("kinds"), (q) =>
    saveKinds(q, w.locationId, w.importId, {
      kinds: form.getAll("categories").map((c, n) => ({ category: String(c), costGroup: text(form, `group.${n}`), all: checked(form, `all.${n}`) })),
      areas: ids(form).map((id) => ({ id, include: checked(form, `include.${id}`), name: text(form, `name.${id}`) })),
    }),
  );
  redirect(withNotice(w.step("items"), "ok", "Kinds and storage areas saved."));
}

function itemQuery(form: FormData): { query: ItemQuery; search: string } {
  const filter = text(form, "filter") as ItemFilter;
  const query: ItemQuery = {
    filter: ITEM_FILTERS.includes(filter) ? filter : "needs",
    search: text(form, "q").slice(0, 80),
    category: form.get("cat") == null ? null : text(form, "cat"),
    page: Math.max(1, num(form, "page") ?? 1),
  };
  const params = new URLSearchParams({ filter: query.filter });
  if (query.search) params.set("q", query.search);
  if (query.category != null) params.set("cat", query.category);
  if (query.page > 1) params.set("page", String(query.page));
  return { query, search: `&${params}` };
}

export async function saveItemsAction(form: FormData) {
  const w = wizard(form);
  const { query, search } = itemQuery(form);
  const here = w.step("items", search);
  const intent = text(form, "intent");
  if (intent === "all-in" || intent === "all-out") {
    const changed = await act(w.locationId, here, (q) => includeMatchingItems(q, w.locationId, w.importId, query, intent === "all-in"));
    redirect(withNotice(w.step("items", search.replace(/&page=\d+/, "")), "ok", `${changed} item${changed === 1 ? "" : "s"} ${intent === "all-in" ? "ticked to bring in" : "left out"}.`));
  }
  await act(w.locationId, here, (q) =>
    saveStagedItems(
      q,
      w.locationId,
      w.importId,
      ids(form).map((id) => ({
        id,
        include: checked(form, `include.${id}`),
        name: text(form, `name.${id}`),
        costGroup: text(form, `group.${id}`),
        unit: text(form, `unit.${id}`),
        par: num(form, `par.${id}`),
        min: num(form, `min.${id}`),
        areas: form.getAll(`areas.${id}`).map(String),
      })),
    ),
  );
  redirect(withNotice(intent === "next" ? w.step("products") : here, "ok", "Items saved."));
}

export async function saveProductsAction(form: FormData) {
  const w = wizard(form);
  const all = checked(form, "all");
  const page = Math.max(1, num(form, "page") ?? 1);
  const here = w.step("products", `${all ? "&all=1" : ""}${page > 1 ? `&page=${page}` : ""}`);
  await act(w.locationId, here, (q) =>
    saveStagedProducts(
      q,
      w.locationId,
      w.importId,
      ids(form).map((id) => ({
        id,
        include: checked(form, `include.${id}`),
        code: text(form, `code.${id}`),
        unitsPerPack: num(form, `units.${id}`),
        price: num(form, `price.${id}`),
        pricedBy: text(form, `by.${id}`),
      })),
    ),
  );
  // Saved rows drop off the "to check" list, so the same page number now shows the next ones.
  redirect(withNotice(text(form, "intent") === "next" ? w.step("review") : w.step("products", all ? `&all=1${page > 1 ? `&page=${page}` : ""}` : ""), "ok", "Saved."));
}

export async function finishImportAction(form: FormData) {
  const w = wizard(form);
  await act(w.locationId, w.step("review"), (q) => finishImport(q, w.locationId, w.importId, { openingStock: checked(form, "openingStock") }));
  revalidatePath(`/sites/${w.locationId}`, "layout");
  redirect(withNotice(w.base, "ok", "Imported."));
}

export async function discardImportAction(form: FormData) {
  const w = wizard(form);
  await act(w.locationId, w.step("review"), (q) => discardImport(q, w.locationId, w.importId));
  redirect(withNotice(`/sites/${w.locationId}/items/import`, "ok", "That import was thrown away. Nothing was added to the catalog."));
}
