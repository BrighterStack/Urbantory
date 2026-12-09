import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { Empty, SiteShell, buttonClass, cardClass, qty, sitePage, smallInputClass } from "@/components/ui";
import { getCountSheet, isUuid, listAreas } from "@/lib/data";
import { loadSite } from "@/lib/site";
import { submitCountAction } from "../actions";

export default sitePage(async function CountSheetPage({ params, searchParams }: PageProps<"/sites/[locationId]/count/[areaId]">) {
  const { locationId, areaId } = await params;
  if (!isUuid(areaId)) notFound();
  const { site, data } = await loadSite(locationId, async (q) => ({
    area: (await listAreas(q, locationId)).find((a) => a.id === areaId) ?? null,
    items: await getCountSheet(q, locationId, areaId),
  }));
  if (!data.area) notFound();
  const { area, items } = data;

  return (
    <SiteShell
      site={site}
      title={area.name}
      query={await searchParams}
      back={{ href: `/sites/${site.locationId}/count`, label: "Count" }}
    >
      {items.length === 0 ? (
        <Empty>No items are stored here yet. Open an item and tick this area under &quot;Where it is stored&quot;.</Empty>
      ) : (
        <form action={submitCountAction} className="flex flex-col gap-3">
          <input type="hidden" name="locationId" value={site.locationId} />
          <input type="hidden" name="areaId" value={area.id} />
          {/* Sent with the count so a retry on a bad connection is not saved twice. */}
          <input type="hidden" name="clientId" value={randomUUID()} />
          <p className="text-sm opacity-70">Enter what is on the shelf. Use 0 for none. Leave an item blank to skip it.</p>
          <ul className="flex flex-col gap-2">
            {items.map((item) => (
              <li key={item.id} className={`${cardClass} flex flex-col gap-2`}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{item.name}</span>
                  <span className="text-xs opacity-60">
                    {item.lastQty != null ? `last: ${qty(item.lastQty)} ${item.units.at(-1)?.unit ?? ""}` : "first count"}
                  </span>
                </div>
                <div className="flex gap-2">
                  {item.units.map((u) => (
                    <label key={u.unit} className="flex-1 text-xs font-medium capitalize">
                      {u.unit}
                      <input
                        name={`q|${item.id}|${u.unit}`}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        className={`${smallInputClass} text-lg`}
                      />
                    </label>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <button type="submit" className={`${buttonClass} sticky bottom-3`}>
            Submit count
          </button>
        </form>
      )}
    </SiteShell>
  );
});
