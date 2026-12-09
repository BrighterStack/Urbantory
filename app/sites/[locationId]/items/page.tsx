import { ListSearch } from "@/components/list-search";
import Link from "next/link";
import { Empty, SiteShell, buttonClass, cardClass, qty, secondaryButtonClass, sitePage } from "@/components/ui";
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
      <ul id="item-list" className="rows">
        {items.map((i) => {
          const below = i.active && i.counted && i.par != null && i.onHand + i.onOrder < i.par;
          return (
            <li key={i.id}>
              <Link
                href={`${base}/${i.id}`}
                className={`${cardClass} flex items-center justify-between gap-3 hover:bg-black/5 dark:hover:bg-white/10 ${i.active ? "" : "opacity-50"}`}
              >
                <span className="flex flex-col">
                  <span className="font-medium">
                    {i.name}
                    {i.active ? "" : " (not in use)"}
                  </span>
                  <span className="text-sm capitalize opacity-70">
                    {i.costGroup}
                    {i.category ? ` · ${i.category}` : ""}
                    {i.supplierCount === 0 ? " · no supplier yet" : ""}
                    {i.reviewed ? "" : " · needs review"}
                  </span>
                </span>
                <span className="text-right text-sm">
                  <span className={`block font-semibold ${below ? "text-red-600 dark:text-red-400" : ""}`}>
                    {i.counted || i.onHand > 0 ? `${qty(i.onHand)} ${i.baseUnit ?? ""}` : "not counted"}
                  </span>
                  <span className="block opacity-70">
                    {i.par != null ? `par ${qty(i.par)}` : "no par"}
                    {i.onOrder > 0 ? ` · ${qty(i.onOrder)} on order` : ""}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </SiteShell>
  );
});
