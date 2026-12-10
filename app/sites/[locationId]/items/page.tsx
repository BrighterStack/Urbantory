import { ListSearch } from "@/components/list-search";
import Link from "next/link";
import { Empty, SiteShell, buttonClass, qty, secondaryButtonClass, sitePage } from "@/components/ui";
import { COST_GROUPS, listItems } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";

export default sitePage(async function ItemsPage({ params, searchParams }: PageProps<"/sites/[locationId]/items">) {
  const { locationId } = await params;
  const query = await searchParams;
  const { site, data: all } = await loadSite(locationId, (q) => listItems(q, locationId));
  const base = `/sites/${site.locationId}/items`;

  const group = typeof query.group === "string" ? query.group : "";
  const belowOnly = query.below === "1";
  const items = all.filter(
    (i) => (!group || i.costGroup === group) && (!belowOnly || (i.active && i.counted && i.par != null && i.onHand + i.onOrder < i.par)),
  );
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
        {filterLink("All", base, !group && !belowOnly)}
        {COST_GROUPS.map((g) => filterLink(g, `${base}?group=${g}`, group === g))}
        {filterLink("Below par", `${base}?below=1`, belowOnly)}
      </div>

      {items.length === 0 ? <Empty>{all.length === 0 ? "No items yet." : "No items match."}</Empty> : null}

      <ListSearch listId="item-list" count={items.length} placeholder="Search items" />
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
    </SiteShell>
  );
});
