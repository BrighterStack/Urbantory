import { notFound } from "next/navigation";
import { CountForm } from "@/components/count-form";
import { Empty, SiteShell, qty, sitePage } from "@/components/ui";
import { getCountSheet, isUuid, listAreas } from "@/lib/data";
import { loadSite } from "@/lib/site";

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
        <CountForm
          locationId={site.locationId}
          areaId={area.id}
          areaName={area.name}
          items={items.map((item) => ({
            id: item.id,
            name: item.name,
            units: item.units.map((u) => ({ unit: u.unit })),
            last: item.lastQty != null ? `last: ${qty(item.lastQty)} ${item.units.at(-1)?.unit ?? ""}` : "first count",
          }))}
        />
      )}
    </SiteShell>
  );
});
