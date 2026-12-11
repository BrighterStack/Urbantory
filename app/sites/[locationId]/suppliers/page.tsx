import Link from "next/link";
import { Empty, SiteShell, buttonClass, money, sitePage } from "@/components/ui";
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
      {suppliers.length > 0 ? (
        <div className="sheet-wrap">
          <table className="sheet min-w-[36rem]">
            <thead>
              <tr>
                <th>Supplier</th>
                <th className="text-right!">Products</th>
                <th>Order days</th>
                <th>Cutoff</th>
                <th className="text-right!">Minimum</th>
                <th>Takes orders by</th>
              </tr>
            </thead>
            <tbody>
              {suppliers.map((s) => (
                <tr key={s.id} className={`hover:bg-black/5 dark:hover:bg-white/10 ${s.active ? "" : "opacity-50"}`}>
                  <td className="px-2! py-2!">
                    <Link href={`${base}/${s.id}`} className="font-medium underline-offset-2 hover:underline">
                      {s.name}
                    </Link>
                    {s.active ? "" : " (not in use)"}
                  </td>
                  <td className="px-2! text-right tabular-nums">{s.itemCount}</td>
                  <td className="px-2! text-muted">{s.orderDays.length ? s.orderDays.map((d) => DAYS[d]).join(", ") : "—"}</td>
                  <td className="whitespace-nowrap px-2! text-muted">{s.cutoffTime ?? "—"}</td>
                  <td className="whitespace-nowrap px-2! text-right tabular-nums">{s.minimumOrder != null ? money(s.minimumOrder) : "—"}</td>
                  <td className="px-2! text-muted">{s.orderMethod === "sms" ? s.phone ?? "text" : s.email ?? "email"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </SiteShell>
  );
});
