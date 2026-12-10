import Link from "next/link";
import { Empty, SiteShell, secondaryButtonClass, sitePage } from "@/components/ui";
import { listAreas } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { saveAreaAction } from "./actions";

export default sitePage(async function AreasPage({ params, searchParams }: PageProps<"/sites/[locationId]/areas">) {
  const { locationId } = await params;
  const { site, data: areas } = await loadSite(locationId, (q) => listAreas(q, locationId));
  const canEdit = can(site, "manager", "admin");
  const nextOrder = areas.reduce((max, a) => Math.max(max, a.sortOrder), 0) + 1;

  return (
    <SiteShell site={site} title="Storage areas" query={await searchParams}>
      <p className="text-sm opacity-70">
        Where stock is kept: walk-in, dry storage, freezer and so on. The order number sets the order areas appear in.
      </p>

      {areas.length === 0 ? <Empty>No storage areas yet.</Empty> : null}

      {areas.length > 0 || canEdit ? (
        <div className="sheet-wrap">
          <table className="sheet min-w-[30rem]">
            <thead>
              <tr>
                <th>Area</th>
                <th className="num w-20">Order</th>
                <th className="w-20">In use</th>
                <th>Items</th>
                {canEdit ? <th className="w-20" /> : null}
              </tr>
            </thead>
            <tbody>
              {areas.map((a) => {
                const form = `area-${a.id}`;
                const items = (
                  <Link href={`/sites/${site.locationId}/areas/${a.id}`} className="underline">
                    {a.itemCount} item{a.itemCount === 1 ? "" : "s"} · walk order
                  </Link>
                );
                return canEdit ? (
                  <tr key={a.id} className={a.active ? "" : "off"}>
                    <td>
                      <input form={form} name="name" required maxLength={80} defaultValue={a.name} aria-label="Area name" className="font-medium" />
                    </td>
                    <td className="num">
                      <input form={form} name="sortOrder" type="number" inputMode="numeric" defaultValue={a.sortOrder} aria-label="Order" />
                    </td>
                    <td className="text">
                      <input form={form} type="checkbox" name="active" defaultChecked={a.active} aria-label="In use" className="size-5" />
                    </td>
                    <td className="text whitespace-nowrap">{items}</td>
                    <td className="text">
                      <form id={form} action={saveAreaAction}>
                        <input type="hidden" name="locationId" value={site.locationId} />
                        <input type="hidden" name="id" value={a.id} />
                        <button type="submit" className="font-medium text-brand underline">
                          Save
                        </button>
                      </form>
                    </td>
                  </tr>
                ) : (
                  <tr key={a.id} className={a.active ? "" : "off"}>
                    <td className="text font-medium">{a.name}</td>
                    <td className="text num">{a.sortOrder}</td>
                    <td className="text">{a.active ? "Yes" : "No"}</td>
                    <td className="text">{items}</td>
                  </tr>
                );
              })}
              {canEdit ? (
                <tr className="new">
                  <td>
                    <input form="area-new" name="name" required maxLength={80} placeholder="Add an area, e.g. Walk-in cooler" aria-label="New area name" />
                  </td>
                  <td className="num">
                    <input form="area-new" name="sortOrder" type="number" inputMode="numeric" defaultValue={nextOrder} aria-label="Order" />
                  </td>
                  <td />
                  <td />
                  <td className="text">
                    <form id="area-new" action={saveAreaAction}>
                      <input type="hidden" name="locationId" value={site.locationId} />
                      <button type="submit" className={`${secondaryButtonClass} !py-1.5`}>
                        Add
                      </button>
                    </form>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}
      {canEdit ? null : <p className="text-sm opacity-70">Only a manager or admin can change storage areas.</p>}
    </SiteShell>
  );
});
