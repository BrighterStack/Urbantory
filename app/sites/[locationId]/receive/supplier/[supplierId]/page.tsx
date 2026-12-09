import { notFound } from "next/navigation";
import { Empty, SiteShell, sitePage } from "@/components/ui";
import { getSupplier, getSupplierReceiveSheet } from "@/lib/data";
import { loadSite } from "@/lib/site";
import { ReceiveForm } from "../../receive-form";

export default sitePage(async function ReceiveSupplierPage({
  params,
  searchParams,
}: PageProps<"/sites/[locationId]/receive/supplier/[supplierId]">) {
  const { locationId, supplierId } = await params;
  const { site, user, data } = await loadSite(locationId, async (q) => {
    const supplier = await getSupplier(q, locationId, supplierId);
    return supplier ? { supplier, lines: await getSupplierReceiveSheet(q, locationId, supplierId) } : null;
  });
  if (!data) notFound();

  return (
    <SiteShell
      site={site}
      title={`Receive: ${data.supplier.name}`}
      query={await searchParams}
      back={{ href: `/sites/${site.locationId}/receive`, label: "Receive" }}
    >
      {data.lines.length === 0 ? (
        <Empty>This supplier has no products yet.</Empty>
      ) : (
        <ReceiveForm
          clientId={crypto.randomUUID()}
          locationId={site.locationId}
          supplierId={data.supplier.id}
          orderId={null}
          lines={data.lines}
          defaultReceiver={user.email?.split("@")[0] ?? ""}
        />
      )}
    </SiteShell>
  );
});
