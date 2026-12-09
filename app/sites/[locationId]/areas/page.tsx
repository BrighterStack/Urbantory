import Link from "next/link";
import { Empty, Field, SiteShell, buttonClass, cardClass, inputClass, secondaryButtonClass, sitePage, smallInputClass } from "@/components/ui";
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

      <ul className="flex flex-col gap-2">
        {areas.map((a) =>
          canEdit ? (
            <li key={a.id} className={cardClass}>
              <form action={saveAreaAction} className="flex flex-col gap-3">
                <input type="hidden" name="locationId" value={site.locationId} />
                <input type="hidden" name="id" value={a.id} />
                <div className="flex gap-2">
                  <label className="flex-1 text-xs font-medium">
                    Name
                    <input name="name" required maxLength={80} defaultValue={a.name} className={smallInputClass} />
                  </label>
                  <label className="w-20 text-xs font-medium">
                    Order
                    <input name="sortOrder" type="number" inputMode="numeric" defaultValue={a.sortOrder} className={smallInputClass} />
                  </label>
                </div>
                <div className="flex items-center justify-between gap-3 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="active" defaultChecked={a.active} className="size-5" /> In use
                  </label>
                  <Link href={`/sites/${site.locationId}/areas/${a.id}`} className="underline">
                    {a.itemCount} item{a.itemCount === 1 ? "" : "s"} · walk order
                  </Link>
                  <button type="submit" className={secondaryButtonClass}>
                    Save
                  </button>
                </div>
              </form>
            </li>
          ) : (
            <li key={a.id} className={`${cardClass} flex items-center justify-between ${a.active ? "" : "opacity-50"}`}>
              <span className="font-medium">{a.name}</span>
              <span className="text-sm opacity-70">
                {a.itemCount} item{a.itemCount === 1 ? "" : "s"}
              </span>
            </li>
          ),
        )}
      </ul>

      {canEdit ? (
        <form action={saveAreaAction} className={`${cardClass} flex flex-col gap-3`}>
          <h2 className="font-semibold">Add a storage area</h2>
          <input type="hidden" name="locationId" value={site.locationId} />
          <input type="hidden" name="sortOrder" value={nextOrder} />
          <Field label="Name">
            <input name="name" required maxLength={80} placeholder="Walk-in cooler" className={inputClass} />
          </Field>
          <button type="submit" className={buttonClass}>
            Add area
          </button>
        </form>
      ) : (
        <p className="text-sm opacity-70">Only a manager or admin can change storage areas.</p>
      )}
    </SiteShell>
  );
});
