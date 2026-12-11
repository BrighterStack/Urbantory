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
          items={items.map((item) => {
            const base = item.units.at(-1)?.unit ?? "";
            return {
              id: item.id,
              name: item.name,
              // Each unit says what it holds, so "case" is never a guess: "case = 24 each".
              units: item.units.map((u) => ({ unit: u.unit, holds: u.factor !== 1 && base ? `= ${qty(u.factor)} ${base}` : "" })),
              last: item.lastQty != null ? `${qty(item.lastQty)} ${base}` : "first count",
              par: item.par != null ? `${qty(item.par)} ${base}` : "—",
              category: item.category ?? "",
              // How it arrives, so the person knows what they are looking at on the shelf.
              packs: item.packs.slice(0, 3).map((p) => {
                const pack = p.packDescription || p.description;
                const holds = base && p.unitsPerPack !== 1 ? ` (${qty(p.unitsPerPack)} ${base} a pack)` : "";
                return `${pack}${holds} · ${p.supplierName}`;
              }),
            };
          })}
        />
      )}
    </SiteShell>
  );
});
