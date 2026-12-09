import Link from "next/link";
import { notFound } from "next/navigation";
import { Empty, SiteShell, buttonClass, cardClass, sitePage, smallInputClass } from "@/components/ui";
import { isUuid, listAreas, listWalkOrder } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { saveWalkOrderAction } from "../actions";

/** The order items appear in on this area's count sheet, so the sheet follows the walk along the shelves. */
export default sitePage(async function WalkOrderPage({ params, searchParams }: PageProps<"/sites/[locationId]/areas/[areaId]">) {
  const { locationId, areaId } = await params;
  if (!isUuid(areaId)) notFound();
  const { site, data } = await loadSite(locationId, async (q) => ({
    area: (await listAreas(q, locationId)).find((a) => a.id === areaId) ?? null,
    items: await listWalkOrder(q, locationId, areaId),
  }));
  if (!data.area) notFound();
  const canEdit = can(site, "buyer", "manager", "admin");

  return (
    <SiteShell site={site} title={`${data.area.name}: walk order`} query={await searchParams}>
      <p className="text-sm opacity-70">
        Number the items in the order you walk past them. The count sheet for this area follows these numbers. Items with the same number are
        listed by name.
      </p>
      {data.items.length === 0 ? <Empty>No items are kept in this area yet. Add the area on an item to see it here.</Empty> : null}
      {data.items.length > 0 ? (
        <form action={saveWalkOrderAction} className="flex flex-col gap-3">
          <input type="hidden" name="locationId" value={site.locationId} />
          <input type="hidden" name="areaId" value={areaId} />
          <ul className="flex flex-col gap-2">
            {data.items.map((i, index) => (
              <li key={i.itemId} className={`${cardClass} flex items-center justify-between gap-3`}>
                <span className="min-w-0 font-medium">{i.name}</span>
                <label className="w-20 shrink-0 text-xs font-medium">
                  Position
                  <input
                    name={`pos|${i.itemId}`}
                    type="number"
                    inputMode="numeric"
                    min="1"
                    step="1"
                    defaultValue={index + 1}
                    disabled={!canEdit}
                    className={smallInputClass}
                  />
                </label>
              </li>
            ))}
          </ul>
          {canEdit ? (
            <button type="submit" className={buttonClass}>
              Save walk order
            </button>
          ) : (
            <p className="text-sm opacity-70">Only a buyer, manager or admin can change the walk order.</p>
          )}
        </form>
      ) : null}
      <Link href={`/sites/${site.locationId}/areas`} className="text-sm underline">
        Back to storage areas
      </Link>
    </SiteShell>
  );
});
