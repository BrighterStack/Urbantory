import Link from "next/link";
import { Empty, SiteShell, buttonClass, cardClass, money, sitePage } from "@/components/ui";
import { listSuppliers } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default sitePage(async function SuppliersPage({ params, searchParams }: PageProps<"/sites/[locationId]/suppliers">) {
  const { locationId } = await params;
  const { site, data: suppliers } = await loadSite(locationId, (q) => listSuppliers(q, locationId));
  const base = `/sites/${site.locationId}/suppliers`;

  return (
    <SiteShell site={site} title="Suppliers" query={await searchParams}>
      {can(site, "buyer", "manager", "admin") ? (
        <Link href={`${base}/new`} className={buttonClass}>
          Add a supplier
        </Link>
      ) : null}
      {suppliers.length === 0 ? <Empty>No suppliers yet.</Empty> : null}
      <ul className="flex flex-col gap-2">
        {suppliers.map((s) => (
          <li key={s.id}>
            <Link href={`${base}/${s.id}`} className={`${cardClass} flex flex-col gap-1 hover:bg-black/5 dark:hover:bg-white/10 ${s.active ? "" : "opacity-50"}`}>
              <span className="font-medium">
                {s.name}
                {s.active ? "" : " (not in use)"}
              </span>
              <span className="text-sm opacity-70">
                {s.itemCount} product{s.itemCount === 1 ? "" : "s"}
                {s.orderDays.length ? ` · orders ${s.orderDays.map((d) => DAYS[d]).join(", ")}` : ""}
                {s.cutoffTime ? ` · cutoff ${s.cutoffTime}` : ""}
                {s.minimumOrder != null ? ` · minimum ${money(s.minimumOrder)}` : ""}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </SiteShell>
  );
});
