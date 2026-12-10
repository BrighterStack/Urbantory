import Link from "next/link";
import { ListSearch } from "@/components/list-search";
import { Empty, SiteShell, money, secondaryButtonClass, sitePage } from "@/components/ui";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { getToastStatus, listToastMenu } from "@/lib/toast";
import { refreshToastAction } from "../actions";

const HOW: Record<string, string> = {
  SIZE_PRICE: "by size",
  TIME_SPECIFIC_PRICE: "by time of day",
  GROUP_PRICE: "set by its group",
  SEQUENCE_PRICE: "by order chosen",
  SIZE_SEQUENCE_PRICE: "by size and order",
  NONE: "no price",
};

/** What is on the menu in Toast: every item and modifier with its price, and the recipe tied to it. */
export default sitePage(async function ToastMenuPage({ params, searchParams }: PageProps<"/sites/[locationId]/recipes/toast">) {
  const { locationId } = await params;
  const { site, data } = await loadSite(locationId, async (q) => ({ status: await getToastStatus(q, locationId), menu: await listToastMenu(q, locationId) }));
  const base = `/sites/${site.locationId}/recipes`;
  const { status, menu } = data;
  const canEdit = can(site, "manager", "admin");
  const linked = menu.filter((m) => m.active && m.recipeId).length;
  const live = menu.filter((m) => m.active).length;

  return (
    <SiteShell site={site} title="Toast menu" query={await searchParams} back={{ href: base, label: "Recipes" }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          {status.restaurantGuid
            ? status.syncedAt
              ? `${status.items} items and ${status.modifiers} modifiers · ${linked} of ${live} tied to a recipe · last checked ${status.syncedAt}`
              : "Not pulled from Toast yet."
            : "This location has no Toast restaurant ID yet. An admin sets it under Manage."}
        </p>
        {canEdit && status.restaurantGuid ? (
          <form action={refreshToastAction}>
            <input type="hidden" name="locationId" value={site.locationId} />
            <button type="submit" className={secondaryButtonClass}>
              Pull from Toast now
            </button>
          </form>
        ) : null}
      </div>

      {menu.length === 0 ? (
        <Empty>Nothing from Toast yet. Once Toast is connected and this location has its restaurant ID, the menu appears here with its prices.</Empty>
      ) : (
        <>
          <ListSearch listId="toast-menu" count={menu.length} placeholder="Search the Toast menu" />
          <div className="sheet-wrap">
            <table className="sheet min-w-[38rem]">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Where</th>
                  <th>Kind</th>
                  <th className="num">Price</th>
                  <th>Recipe</th>
                </tr>
              </thead>
              <tbody id="toast-menu">
                {menu.map((m) => (
                  <tr key={m.id} className={m.active ? "" : "off"}>
                    <td className="text font-medium">
                      {m.name}
                      {m.active ? "" : <span className="font-normal text-muted"> · off the menu</span>}
                    </td>
                    <td className="text text-muted">{m.groupName ?? "—"}</td>
                    <td className="text whitespace-nowrap">{m.kind === "modifier" ? "Modifier" : "Item"}</td>
                    <td className="text num whitespace-nowrap">
                      {m.price != null ? money(m.price) : <span className="text-muted">{HOW[m.pricingStrategy ?? ""] ?? "set at the till"}</span>}
                    </td>
                    <td className="text">
                      {m.recipeId ? (
                        <Link href={`${base}/${m.recipeId}`} className="font-medium underline">
                          {m.recipeName}
                        </Link>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">To tie a recipe to one of these, open the recipe and choose it under “Sold in Toast as”. The recipe then takes Toast&apos;s price.</p>
        </>
      )}
    </SiteShell>
  );
});
