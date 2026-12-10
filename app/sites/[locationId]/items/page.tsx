import Link from "next/link";
import { Empty, SiteShell, buttonClass, inputClass, qty, secondaryButtonClass, sitePage } from "@/components/ui";
import { COST_GROUPS, ITEM_PAGE_SIZE, listItemsPage } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";

export default sitePage(async function ItemsPage({ params, searchParams }: PageProps<"/sites/[locationId]/items">) {
  const { locationId } = await params;
  const query = await searchParams;
  const group = typeof query.group === "string" ? query.group : "";
  const belowOnly = query.below === "1";
  const search = typeof query.q === "string" ? query.q.trim().slice(0, 80) : "";
  const page = Math.max(1, Number(typeof query.page === "string" ? query.page : 1) || 1);
  const { site, data } = await loadSite(locationId, (q) => listItemsPage(q, locationId, { search, group, below: belowOnly, page }));
  const base = `/sites/${site.locationId}/items`;
  const { items, matching, total } = data;
  const pages = Math.max(1, Math.ceil(matching / ITEM_PAGE_SIZE));
  const link = (over: Record<string, string | number>) => {
    const next = new URLSearchParams();
    const values = { q: search, group, below: belowOnly ? "1" : "", page: "", ...over };
    for (const [k, v] of Object.entries(values)) if (v !== "" && !(k === "page" && Number(v) <= 1)) next.set(k, String(v));
    const text = next.toString();
    return text ? `${base}?${text}` : base;
  };
  const filterLink = (label: string, href: string, on: boolean) => (
    <Link key={label} href={href} className={`${secondaryButtonClass} capitalize ${on ? "!border-brand !bg-brand !text-brand-ink" : ""}`}>
      {label}
    </Link>
  );

  return (
    <SiteShell site={site} title="Items" query={query}>
      {can(site, "buyer", "manager", "admin") ? (
        <div className="flex items-center gap-3">
          <Link href={`${base}/new`} className={buttonClass}>
            Add an item
          </Link>
          <Link href={`${base}/import`} className="text-sm underline">
            Import from a spreadsheet
          </Link>
        </div>
      ) : null}

      <div className="-mx-3 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none]">
        {filterLink("All", link({ group: "", below: "" }), !group && !belowOnly)}
        {COST_GROUPS.map((g) => filterLink(g, link({ group: g, below: "" }), group === g))}
        {filterLink("Below par", link({ group: "", below: "1" }), belowOnly)}
      </div>

      {total >= 8 ? (
        <form method="get" className="flex items-end gap-2">
          {group ? <input type="hidden" name="group" value={group} /> : null}
          {belowOnly ? <input type="hidden" name="below" value="1" /> : null}
          <label className="min-w-0 flex-1 text-xs font-medium">
            Search
            <input name="q" type="search" defaultValue={search} placeholder="Item, category, supplier or supplier code" className={inputClass} />
          </label>
          <button type="submit" className={`${secondaryButtonClass} py-2.5`}>
            Search
          </button>
          {search ? (
            <Link href={link({ q: "" })} className="py-2.5 text-sm underline">
              Clear
            </Link>
          ) : null}
        </form>
      ) : null}

      {items.length === 0 ? <Empty>{total === 0 ? "No items yet." : "No items match."}</Empty> : null}
      {total > 0 && (search || group || belowOnly || pages > 1) ? (
        <p className="text-sm text-muted">
          {matching} of {total} item{total === 1 ? "" : "s"}
          {pages > 1 ? ` · page ${Math.min(page, pages)} of ${pages}` : ""}
        </p>
      ) : null}

      {items.length > 0 ? (
        <div className="sheet-wrap">
          <table className="sheet min-w-[40rem]">
            <thead>
              <tr>
                <th>Item</th>
                <th>Group</th>
                <th>Category</th>
                <th className="num">On hand</th>
                <th className="num">Par</th>
                <th className="num">On order</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody id="item-list">
              {items.map((i) => {
                const below = i.active && i.counted && i.par != null && i.onHand + i.onOrder < i.par;
                const notes = [i.active ? "" : "not in use", i.supplierCount === 0 ? "no supplier" : "", i.reviewed ? "" : "needs review", below ? "below par" : ""].filter(Boolean);
                return (
                  <tr key={i.id} className={i.active ? "" : "off"}>
                    <td className="text">
                      <Link href={`${base}/${i.id}`} className="font-medium hover:underline">
                        {i.name}
                      </Link>
                    </td>
                    <td className="text capitalize">{i.costGroup}</td>
                    <td className="text text-muted">{i.category ?? "—"}</td>
                    <td className={`text num whitespace-nowrap font-semibold ${below ? "text-red-600 dark:text-red-400" : ""}`}>
                      {i.counted || i.onHand > 0 ? `${qty(i.onHand)} ${i.baseUnit ?? ""}` : <span className="font-normal text-muted">not counted</span>}
                    </td>
                    <td className="text num">{i.par != null ? qty(i.par) : <span className="text-muted">—</span>}</td>
                    <td className="text num">{i.onOrder > 0 ? qty(i.onOrder) : <span className="text-muted">—</span>}</td>
                    <td className={`text whitespace-nowrap ${below ? "text-red-600 dark:text-red-400" : "text-muted"}`}>{notes.join(" · ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {pages > 1 ? (
        <div className="flex items-center justify-between gap-3">
          {page > 1 ? (
            <Link href={link({ page: page - 1 })} className={secondaryButtonClass}>
              Previous
            </Link>
          ) : (
            <span />
          )}
          {page < pages ? (
            <Link href={link({ page: page + 1 })} className={secondaryButtonClass}>
              Next
            </Link>
          ) : null}
        </div>
      ) : null}
    </SiteShell>
  );
});
