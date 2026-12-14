import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Empty, SiteShell, buttonClass, cardClass, inputClass, money, secondaryButtonClass, sitePage, smallInputClass } from "@/components/ui";
import {
  ITEM_FILTERS,
  STEP_LABELS,
  WIZARD_PAGE_SIZE,
  WIZARD_STEPS,
  getImport,
  listKinds,
  listStagedAreas,
  listStagedItems,
  listStagedProducts,
  listStagedSuppliers,
  reviewImport,
  type ImportInfo,
  type ItemFilter,
  type WizardStep,
} from "@/lib/catalog/wizard-data";
import { COST_GROUPS, isUuid, listCountUnits } from "@/lib/data";
import { can, type Queryable } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { discardImportAction, finishImportAction, saveItemsAction, saveKindsAction, saveProductsAction, saveSuppliersAction } from "../wizard-actions";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const FILTER_LABELS: Record<ItemFilter, string> = { needs: "Missing something", in: "Bringing in", out: "Left out", all: "All" };
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

type Ctx = { locationId: string; importId: string; base: string };

async function loadStep(q: Queryable, locationId: string, info: ImportInfo, step: WizardStep, query: Record<string, string | string[] | undefined>) {
  const filter = (ITEM_FILTERS.includes(one(query.filter) as ItemFilter) ? one(query.filter) : "needs") as ItemFilter;
  const page = Math.max(1, Number(one(query.page)) || 1);
  if (step === "suppliers") return { step, suppliers: await listStagedSuppliers(q, locationId, info.id) } as const;
  if (step === "kinds") return { step, kinds: await listKinds(q, info.id), areas: await listStagedAreas(q, info.id) } as const;
  if (step === "items") {
    const search = one(query.q).trim().slice(0, 80);
    const category = typeof query.cat === "string" && query.cat !== "*" ? query.cat : null;
    return {
      step,
      filter,
      search,
      category,
      page,
      list: await listStagedItems(q, info.id, { filter, search, category, page }),
      areas: (await listStagedAreas(q, info.id)).filter((a) => a.include),
      siteUnits: await listCountUnits(q, locationId),
    } as const;
  }
  if (step === "products") {
    const all = query.all === "1";
    return { step, all, page, list: await listStagedProducts(q, info.id, { needsOnly: !all, page }) } as const;
  }
  return { step, review: await reviewImport(q, locationId, info.id) } as const;
}

export default sitePage(async function ImportWizardPage({ params, searchParams }: PageProps<"/sites/[locationId]/items/import/[importId]">) {
  const { locationId, importId } = await params;
  const query = await searchParams;
  if (!isUuid(importId)) notFound();
  const step = (WIZARD_STEPS.includes(one(query.step) as WizardStep) ? one(query.step) : "suppliers") as WizardStep;
  const { site, data } = await loadSite(locationId, async (q, s) => {
    if (!can(s, "buyer", "manager", "admin")) return null;
    const info = await getImport(q, locationId, importId);
    if (!info) return null;
    return { info, view: info.status === "draft" ? await loadStep(q, locationId, info, step, query) : null };
  });
  if (!data) notFound();
  const { info, view } = data;
  const base = `/sites/${site.locationId}/items/import/${info.id}`;
  const ctx: Ctx = { locationId: site.locationId, importId: info.id, base };

  return (
    <SiteShell site={site} title="Import the catalog, step by step" query={query} back={{ href: `/sites/${site.locationId}/items/import`, label: "Import" }}>
      {info.status === "done" ? <Done info={info} siteBase={`/sites/${site.locationId}`} /> : null}
      {info.status === "discarded" ? <Empty>This import was thrown away. Nothing from it is in the catalog.</Empty> : null}
      {view ? (
        <>
          <nav aria-label="Steps" className="-mx-3 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none]">
            {WIZARD_STEPS.map((s, n) => (
              <Link
                key={s}
                href={`${base}?step=${s}`}
                aria-current={s === step ? "step" : undefined}
                className={`${secondaryButtonClass} ${s === step ? "!border-brand !bg-brand !text-brand-ink" : ""}`}
              >
                {n + 1}. {STEP_LABELS[s]}
                {info.progress[s] ? " ✓" : ""}
              </Link>
            ))}
          </nav>
          <p className="text-sm text-muted">
            Nothing here is in the catalog until you press Import on the last step. You can leave and come back: every step keeps what you saved.
          </p>
          {view.step === "suppliers" ? <SuppliersStep ctx={ctx} view={view} /> : null}
          {view.step === "kinds" ? <KindsStep ctx={ctx} view={view} /> : null}
          {view.step === "items" ? <ItemsStep ctx={ctx} view={view} /> : null}
          {view.step === "products" ? <ProductsStep ctx={ctx} view={view} /> : null}
          {view.step === "review" ? <ReviewStep ctx={ctx} view={view} /> : null}
        </>
      ) : null}
    </SiteShell>
  );
});

type View = Awaited<ReturnType<typeof loadStep>>;
type StepProps<S extends WizardStep> = { ctx: Ctx; view: Extract<View, { step: S }> };

function Hidden({ ctx, children }: { ctx: Ctx; children?: ReactNode }) {
  return (
    <>
      <input type="hidden" name="locationId" value={ctx.locationId} />
      <input type="hidden" name="importId" value={ctx.importId} />
      {children}
    </>
  );
}
const Missing = ({ what }: { what: string[] }) =>
  what.length ? <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">Missing: {what.join(", ")}</span> : null;

function Pager({ page, pages, href }: { page: number; pages: number; href: (page: number) => string }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      {page > 1 ? (
        <Link href={href(page - 1)} className={secondaryButtonClass}>
          Previous
        </Link>
      ) : (
        <span />
      )}
      <span className="text-muted">
        Page {Math.min(page, pages)} of {pages}
      </span>
      {page < pages ? (
        <Link href={href(page + 1)} className={secondaryButtonClass}>
          Next
        </Link>
      ) : (
        <span />
      )}
    </div>
  );
}

// ---- 1. Suppliers ---------------------------------------------------------------------------

function SuppliersStep({ ctx, view }: StepProps<"suppliers">) {
  const ticked = view.suppliers.filter((s) => s.include);
  const short = ticked.filter((s) => s.missing.length > 0 && !s.alreadyHere).length;
  return (
    <form action={saveSuppliersAction} className="flex flex-col gap-3">
      <Hidden ctx={ctx} />
      <p className="text-sm">
        <b>{ticked.length}</b> of {view.suppliers.length} suppliers are ticked to bring in.{" "}
        {short ? `${short} are missing something: fill in what you know, the rest can be added later on the supplier's page.` : "None of them are missing anything."}
      </p>
      {view.suppliers.map((s) => (
        <fieldset key={s.id} className={`${cardClass} flex flex-col gap-2 ${s.include ? "" : "opacity-70"}`}>
          <input type="hidden" name="ids" value={s.id} />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <input type="checkbox" name={`include.${s.id}`} defaultChecked={s.include} aria-label={`Bring in ${s.data.name}`} className="size-5 shrink-0" />
              <input name={`name.${s.id}`} defaultValue={s.data.name} required maxLength={120} aria-label="Supplier name" className={`${smallInputClass} font-semibold`} />
            </label>
            <span className="text-xs text-muted">
              {s.products} product{s.products === 1 ? "" : "s"}
            </span>
          </div>
          {s.alreadyHere ? (
            <p className="text-xs text-muted">Already in Urbantory. It is left as it is; only its new products are added.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                <Missing what={s.missing} />
              </div>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                <label className="col-span-2 text-xs font-medium">
                  Email for orders
                  <input name={`email.${s.id}`} type="email" defaultValue={s.data.email ?? ""} className={smallInputClass} />
                </label>
                <label className="text-xs font-medium">
                  Phone for texts
                  <input name={`phone.${s.id}`} type="tel" defaultValue={s.data.phone ?? ""} maxLength={40} className={smallInputClass} />
                </label>
                <label className="text-xs font-medium">
                  Send orders by
                  <select name={`method.${s.id}`} defaultValue={s.data.orderMethod ?? ""} className={smallInputClass}>
                    <option value="">Not set</option>
                    <option value="email">Email</option>
                    <option value="sms">Text</option>
                  </select>
                </label>
                <label className="text-xs font-medium">
                  Minimum order ($)
                  <input name={`minimum.${s.id}`} type="number" min="0" step="0.01" inputMode="decimal" defaultValue={s.data.minimumOrder ?? ""} className={smallInputClass} />
                </label>
              </div>
              <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
                <div className="flex flex-col gap-1 text-xs font-medium">
                  Order days
                  <span className="flex flex-wrap gap-1">
                    {DAYS.map((d, n) => (
                      <label key={d} className="flex cursor-pointer items-center gap-1 rounded-md border border-line px-1.5 py-1 font-normal">
                        <input type="checkbox" name={`days.${s.id}`} value={n} defaultChecked={s.data.orderDays.includes(n)} className="size-4" />
                        {d}
                      </label>
                    ))}
                  </span>
                </div>
                <label className="text-xs font-medium">
                  Order by (cutoff)
                  <input name={`cutoff.${s.id}`} type="time" defaultValue={s.data.cutoffTime ?? ""} className={smallInputClass} />
                </label>
              </div>
            </>
          )}
        </fieldset>
      ))}
      <button type="submit" className={`${buttonClass} self-start`}>
        Save and go on
      </button>
    </form>
  );
}

// ---- 2. Kinds and storage areas -----------------------------------------------------------------

function KindsStep({ ctx, view }: StepProps<"kinds">) {
  return (
    <form action={saveKindsAction} className="flex flex-col gap-4">
      <Hidden ctx={ctx} />
      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">What kind of thing is in each category?</h2>
        <p className="text-sm text-muted">
          The file does not say whether an item is food, a drink, packaging or supplies, and margins only count food and drinks. The first answers below are a guess: set each one. Single
          items can be changed on the next step.
        </p>
        {view.kinds.length === 0 ? <Empty>No items are ticked to bring in yet.</Empty> : null}
        {view.kinds.length > 0 ? (
          <div className="sheet-wrap">
            <table className="sheet min-w-[36rem]">
              <thead>
                <tr>
                  <th>Category</th>
                  <th className="num">Items</th>
                  <th>For example</th>
                  <th>Kind</th>
                </tr>
              </thead>
              <tbody>
                {view.kinds.map((k, n) => (
                  <tr key={k.category}>
                    <td className="text font-medium">
                      <input type="hidden" name="categories" value={k.category} />
                      {k.category || <span className="text-muted">(no category)</span>}
                    </td>
                    <td className="text num">{k.items}</td>
                    <td className="text text-xs text-muted">{k.examples.join(" · ")}</td>
                    <td>
                      <select name={`group.${n}`} defaultValue={k.costGroup} aria-label={`Kind for ${k.category || "items with no category"}`} className={`${smallInputClass} capitalize`}>
                        {COST_GROUPS.map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                      {k.mixed ? (
                        <label className="flex items-center gap-1.5 px-1 pb-1 text-xs text-muted">
                          <input type="checkbox" name={`all.${n}`} className="size-4" />
                          These are a mix. Tick to set them all to this, or leave it and check them one by one on the next step.
                        </label>
                      ) : (
                        <input type="hidden" name={`all.${n}`} value="1" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      {view.areas.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">Storage areas</h2>
          <p className="text-sm text-muted">Where things are kept. Rename any, or untick one you do not use. An area with no items is not created.</p>
          <div className="sheet-wrap">
            <table className="sheet">
              <thead>
                <tr>
                  <th className="w-10">Use</th>
                  <th>Storage area</th>
                  <th className="num">Items</th>
                </tr>
              </thead>
              <tbody>
                {view.areas.map((a) => (
                  <tr key={a.id}>
                    <td className="text">
                      <input type="hidden" name="ids" value={a.id} />
                      <input type="checkbox" name={`include.${a.id}`} defaultChecked={a.include} aria-label={`Use ${a.data.name}`} className="size-5" />
                    </td>
                    <td>
                      <input name={`name.${a.id}`} defaultValue={a.data.name} required maxLength={60} aria-label="Storage area name" className={smallInputClass} />
                    </td>
                    <td className="text num">{a.items}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <button type="submit" className={`${buttonClass} self-start`}>
        Save and go on
      </button>
    </form>
  );
}

// ---- 3. Items ---------------------------------------------------------------------------

function ItemsStep({ ctx, view }: StepProps<"items">) {
  const { list, filter, search, category, page } = view;
  const pages = Math.max(1, Math.ceil(list.matching / WIZARD_PAGE_SIZE));
  const href = (over: { filter?: string; page?: number }) => {
    const p = new URLSearchParams({ step: "items", filter: over.filter ?? filter });
    if (search) p.set("q", search);
    if (category != null) p.set("cat", category);
    if ((over.page ?? 1) > 1) p.set("page", String(over.page));
    return `${ctx.base}?${p}`;
  };
  const units = [...new Set([...view.siteUnits, ...list.units])].sort();
  const state = (
    <>
      <input type="hidden" name="filter" value={filter} />
      <input type="hidden" name="q" value={search} />
      {category != null ? <input type="hidden" name="cat" value={category} /> : null}
    </>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="-mx-3 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none]">
        {ITEM_FILTERS.map((f) => (
          <Link key={f} href={href({ filter: f })} className={`${secondaryButtonClass} ${f === filter ? "!border-brand !bg-brand !text-brand-ink" : ""}`}>
            {FILTER_LABELS[f]}
          </Link>
        ))}
      </div>
      <form method="get" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="step" value="items" />
        <input type="hidden" name="filter" value={filter} />
        <label className="min-w-40 flex-1 text-xs font-medium">
          Search by name
          <input name="q" type="search" defaultValue={search} className={inputClass} />
        </label>
        <label className="text-xs font-medium">
          Category
          <select name="cat" defaultValue={category ?? "*"} className={inputClass}>
            <option value="*">Any</option>
            {list.categories.map((c) => (
              <option key={c} value={c}>
                {c || "(no category)"}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={`${secondaryButtonClass} py-2.5`}>
          Show
        </button>
      </form>
      <p className="text-sm text-muted">
        {filter === "needs" ? "Ticked items with something missing: fill in what you know. An item can come in without a par or a storage area and be finished later. " : ""}
        {filter === "out" ? "Not ticked, so not brought in. Items that were never counted, shelved or given a par start here. " : ""}
        {list.matching} item{list.matching === 1 ? "" : "s"} shown by this search.
      </p>

      {list.items.length === 0 ? (
        <Empty>{filter === "needs" ? "No ticked item is missing anything." : "No items match."}</Empty>
      ) : (
        <form action={saveItemsAction} className="flex flex-col gap-3">
          <Hidden ctx={ctx}>
            {state}
            <input type="hidden" name="page" value={page} />
          </Hidden>
          <div className="sheet-wrap">
            <table className="sheet min-w-[58rem]">
              <thead>
                <tr>
                  <th className="w-10">Bring in</th>
                  <th>Item</th>
                  <th>Kind</th>
                  <th>Count unit</th>
                  <th className="num">Par</th>
                  <th className="num">Min</th>
                  <th>Kept in</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((i) => {
                  const kept = view.areas.filter((a) => i.data.areas.includes(a.ref));
                  return (
                    <tr key={i.id} className={i.include ? "" : "off"}>
                      <td className="text">
                        <input type="hidden" name="ids" value={i.id} />
                        <input type="checkbox" name={`include.${i.id}`} defaultChecked={i.include} aria-label={`Bring in ${i.data.name}`} className="size-5" />
                      </td>
                      <td className="min-w-64">
                        <input name={`name.${i.id}`} defaultValue={i.data.name} required maxLength={160} aria-label="Item name" className={`${smallInputClass} font-medium`} />
                        <span className="flex flex-wrap items-center gap-1.5 px-2 pb-1 text-xs text-muted">
                          {i.data.category || "no category"} · {i.products} supplier product{i.products === 1 ? "" : "s"}
                          <Missing what={i.missing} />
                        </span>
                      </td>
                      <td>
                        <select name={`group.${i.id}`} defaultValue={i.data.costGroup} aria-label="Kind" className={`${smallInputClass} capitalize`}>
                          {COST_GROUPS.map((g) => (
                            <option key={g} value={g}>
                              {g}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select name={`unit.${i.id}`} defaultValue={i.data.unit} aria-label="Count unit" className={smallInputClass}>
                          {[...new Set([...units, i.data.unit])].map((u) => (
                            <option key={u} value={u}>
                              {u}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="num w-24">
                        <input name={`par.${i.id}`} type="number" min="0" step="any" inputMode="decimal" defaultValue={i.data.par ?? ""} aria-label="Par" className={smallInputClass} />
                      </td>
                      <td className="num w-24">
                        <input name={`min.${i.id}`} type="number" min="0" step="any" inputMode="decimal" defaultValue={i.data.min ?? ""} aria-label="Minimum" className={smallInputClass} />
                      </td>
                      <td className="text min-w-40">
                        {view.areas.length === 0 ? (
                          <span className="text-muted">—</span>
                        ) : (
                          <details>
                            <summary className="cursor-pointer text-sm">{kept.length ? kept.map((a) => a.data.name).join(", ") : <span className="text-amber-700 dark:text-amber-400">Choose</span>}</summary>
                            <span className="mt-1 flex flex-col gap-1">
                              {view.areas.map((a) => (
                                <label key={a.id} className="flex items-center gap-1.5 text-sm">
                                  <input type="checkbox" name={`areas.${i.id}`} value={a.ref} defaultChecked={i.data.areas.includes(a.ref)} className="size-4" />
                                  {a.data.name}
                                </label>
                              ))}
                            </span>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" name="intent" value="save" className={buttonClass}>
              Save this page
            </button>
            <button type="submit" name="intent" value="next" className={secondaryButtonClass}>
              Save and go on to pack sizes
            </button>
          </div>
          <Pager page={page} pages={pages} href={(p) => href({ page: p })} />
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3 text-sm">
            <span className="text-muted">All {list.matching} shown by this search:</span>
            <button type="submit" name="intent" value="all-in" formNoValidate className={secondaryButtonClass}>
              Bring them all in
            </button>
            <button type="submit" name="intent" value="all-out" formNoValidate className={secondaryButtonClass}>
              Leave them all out
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---- 4. Supplier products: pack sizes and prices ------------------------------------------------

function ProductsStep({ ctx, view }: StepProps<"products">) {
  const { list, all, page } = view;
  const pages = Math.max(1, Math.ceil(list.matching / WIZARD_PAGE_SIZE));
  const href = (o: { all?: boolean; page?: number }) => `${ctx.base}?step=products${(o.all ?? all) ? "&all=1" : ""}${(o.page ?? 1) > 1 ? `&page=${o.page}` : ""}`;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">
        What each supplier sells for the ticked items. The pack size is how many count units come in one pack: orders, stock and plate costs all depend on it. A product with no pack
        size is left out: if you do not know it, untick the product and add it later from the item&apos;s page.
      </p>
      <div className="flex gap-1.5">
        <Link href={href({ all: false })} className={`${secondaryButtonClass} ${all ? "" : "!border-brand !bg-brand !text-brand-ink"}`}>
          To check ({list.needing})
        </Link>
        <Link href={href({ all: true })} className={`${secondaryButtonClass} ${all ? "!border-brand !bg-brand !text-brand-ink" : ""}`}>
          All
        </Link>
      </div>
      {list.products.length === 0 ? (
        <>
          <Empty>{all ? "No supplier products for the ticked items." : "Nothing left to check."}</Empty>
          <Link href={`${ctx.base}?step=review`} className={`${buttonClass} self-start`}>
            Go on to review
          </Link>
        </>
      ) : (
        <form action={saveProductsAction} className="flex flex-col gap-3">
          <Hidden ctx={ctx}>
            {all ? <input type="hidden" name="all" value="1" /> : null}
            <input type="hidden" name="page" value={page} />
          </Hidden>
          <div className="sheet-wrap">
            <table className="sheet min-w-[58rem]">
              <thead>
                <tr>
                  <th className="w-10">Bring in</th>
                  <th>Product</th>
                  <th>Supplier&apos;s code</th>
                  <th className="num">In one pack</th>
                  <th className="num">Price</th>
                  <th>Priced by</th>
                </tr>
              </thead>
              <tbody>
                {list.products.map((p) => (
                  <tr key={p.id} className={p.include ? "" : "off"}>
                    <td className="text">
                      <input type="hidden" name="ids" value={p.id} />
                      <input type="checkbox" name={`include.${p.id}`} defaultChecked={p.include} aria-label={`Bring in ${p.data.description}`} className="size-5" />
                    </td>
                    <td className="text min-w-64">
                      <span className="font-medium">{p.data.description}</span>
                      <span className="block text-xs text-muted">
                        {p.supplier} · for {p.item}
                        {p.data.price != null && p.data.unitsPerPack ? ` · ${money(p.data.price / p.data.unitsPerPack)} per ${p.unit}` : ""}
                      </span>
                      {p.data.check ? <span className="mt-0.5 inline-block rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">{p.data.check}</span> : null}
                    </td>
                    <td className="w-36">
                      <input name={`code.${p.id}`} defaultValue={p.data.code ?? ""} maxLength={60} aria-label="Supplier's code" className={smallInputClass} />
                    </td>
                    <td className="num w-36">
                      <span className="flex items-center gap-1">
                        <input name={`units.${p.id}`} type="number" min="0" step="any" inputMode="decimal" defaultValue={p.data.unitsPerPack ?? ""} aria-label={`How many ${p.unit} in one pack`} className={smallInputClass} />
                        <span className="shrink-0 pr-1 text-xs text-muted">{p.unit}</span>
                      </span>
                    </td>
                    <td className="num w-28">
                      <input name={`price.${p.id}`} type="number" min="0" step="any" inputMode="decimal" defaultValue={p.data.price ?? ""} aria-label="Price" className={smallInputClass} />
                    </td>
                    <td className="w-28">
                      <select name={`by.${p.id}`} defaultValue={p.data.pricedBy} aria-label="Priced by" className={smallInputClass}>
                        <option value="pack">Pack</option>
                        <option value="weight">Weight</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" name="intent" value="save" className={buttonClass}>
              {all ? "Save this page" : "These are right: save and show the next"}
            </button>
            <button type="submit" name="intent" value="next" className={secondaryButtonClass}>
              Save and go on to review
            </button>
          </div>
          <Pager page={page} pages={pages} href={(n) => href({ page: n })} />
        </form>
      )}
    </div>
  );
}

// ---- 5. Review ---------------------------------------------------------------------------

function ReviewStep({ ctx, view }: StepProps<"review">) {
  const r = view.review;
  const step = (s: WizardStep, extra = "") => `${ctx.base}?step=${s}${extra}`;
  const todo: { text: string; href: string; stops?: boolean }[] = [];
  if (r.itemsUnconfirmed) todo.push({ text: `${r.itemsUnconfirmed} items have a kind (food, beverage, packaging, supplies) that is still a guess. Check them here: saving a page confirms it. Or set a whole category on the Kinds step.`, href: step("items", "&filter=needs"), stops: true });
  if (r.productsNoPack) todo.push({ text: `${r.productsNoPack} supplier products have no pack size. They will be left out unless you fill it in.`, href: step("products") });
  if (r.productsToCheck) todo.push({ text: `${r.productsToCheck} supplier products have a pack size nobody has checked.`, href: step("products") });
  if (r.itemsNoSupplier) todo.push({ text: `${r.itemsNoSupplier} items have no supplier, so they cannot be ordered yet.`, href: step("items", "&filter=needs") });
  if (r.itemsNoPar) todo.push({ text: `${r.itemsNoPar} items have no par, so they never show as "below par".`, href: step("items", "&filter=needs") });
  if (r.itemsNoArea) todo.push({ text: `${r.itemsNoArea} items are not in a storage area, so they are on no count sheet.`, href: step("items", "&filter=needs") });
  for (const s of r.suppliersMissing.slice(0, 30)) todo.push({ text: `${s.name}: missing ${s.missing.join(", ")}.`, href: step("suppliers") });
  const blocked = r.items === 0 || todo.some((t) => t.stops);
  return (
    <div className="flex flex-col gap-4">
      <section className={`${cardClass} flex flex-col gap-1 text-sm`}>
        <h2 className="text-base font-semibold">What will be brought in</h2>
        <p>
          <b>{r.items}</b> items ({r.itemsLeftOut} left out){r.itemsAlreadyHere ? `, of which ${r.itemsAlreadyHere} are already in Urbantory and are left as they are` : ""}.
        </p>
        <p>
          <b>{r.suppliers}</b> suppliers{r.suppliersAlreadyHere ? ` (${r.suppliersAlreadyHere} already here, left as they are)` : ""}.
        </p>
        <p>
          <b>{r.products - r.productsNoPack}</b> supplier products with a pack size and price history.
        </p>
        <p>
          <b>{r.areas}</b> storage areas.
        </p>
        {r.newUnits.length ? <p className="text-muted">Count units this location does not have yet: {r.newUnits.join(", ")}. An admin&apos;s import adds them; anyone else is asked to get an admin to.</p> : null}
        <p className="text-muted">New items come in marked &quot;not reviewed&quot;, so they do not feed plate costs until someone has looked at each one.</p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">{todo.length ? "Still missing" : "Nothing is missing"}</h2>
        {todo.map((t) => (
          <Link key={t.text} href={t.href} className={`rounded-lg border p-2.5 text-sm hover:underline ${t.stops ? "border-red-600/30 bg-red-600/10" : "border-amber-500/30 bg-amber-500/10"}`}>
            {t.text}
          </Link>
        ))}
        {todo.length && !blocked ? <p className="text-sm text-muted">You can import now and finish these later in Items and Suppliers.</p> : null}
      </section>

      <form action={finishImportAction} className="flex flex-col gap-3">
        <Hidden ctx={ctx} />
        {r.withStock ? (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="openingStock" className="mt-0.5 size-5 shrink-0" />
            <span>
              Use the stock numbers in the file as the opening count for {r.withStock} items.
              <span className="block text-xs text-muted">Only tick this if those numbers are from today. Otherwise leave it and do a first count in Urbantory.</span>
            </span>
          </label>
        ) : null}
        <button type="submit" disabled={blocked} className={`${buttonClass} self-start`}>
          Import {r.items} items into the catalog
        </button>
        <p className="text-xs text-muted">This can take a minute for a big catalog. Either everything ticked comes in, or nothing does.</p>
      </form>
      <form action={discardImportAction} className="border-t border-line pt-3">
        <Hidden ctx={ctx} />
        <button type="submit" className="text-sm text-red-700 underline dark:text-red-400">
          Throw this import away
        </button>
      </form>
    </div>
  );
}

function Done({ info, siteBase }: { info: ImportInfo; siteBase: string }) {
  const s = info.summary;
  return (
    <div className={`${cardClass} flex flex-col gap-2 text-sm`}>
      <h2 className="text-base font-semibold">This import is finished</h2>
      {s ? (
        <>
          <p>
            {s.itemsAdded} new items ({s.itemsKept} already there and left alone), {s.suppliersAdded} new suppliers, {s.productsAdded} supplier products added and {s.productsUpdated} updated.
            {s.areasAdded ? ` ${s.areasAdded} storage area${s.areasAdded === 1 ? "" : "s"} added.` : ""}
            {s.openingCounts ? ` ${s.openingCounts} items given an opening count.` : ""}
            {s.unitsAdded?.length ? ` Count units added: ${s.unitsAdded.join(", ")}.` : ""}
            {s.productsLeftOut ? ` ${s.productsLeftOut} supplier products were left out because they had no pack size.` : ""}
          </p>
          {s.notes?.length ? (
            <div>
              <b>To check:</b>
              {s.notes.slice(0, 50).map((n) => (
                <p key={n}>{n.replace(/^Line \d+: /, "")}</p>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      <div className="flex gap-3">
        <Link href={`${siteBase}/items`} className="underline">
          See the items
        </Link>
        <Link href={`${siteBase}/suppliers`} className="underline">
          See the suppliers
        </Link>
      </div>
    </div>
  );
}
