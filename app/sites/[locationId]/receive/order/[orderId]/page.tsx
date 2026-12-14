import { notFound } from "next/navigation";
import { SiteShell, sitePage } from "@/components/ui";
import { getOrder, getSupplierReceiveSheet } from "@/lib/data";
import { loadSite } from "@/lib/site";
import { ReceiveForm } from "../../receive-form";

export default sitePage(async function ReceiveOrderPage({
  params,
  searchParams,
}: PageProps<"/sites/[locationId]/receive/order/[orderId]">) {
  const { locationId, orderId } = await params;
  const { site, user, data } = await loadSite(locationId, async (q) => {
    const found = await getOrder(q, locationId, orderId);
    return found ? { order: found, supplierSheet: await getSupplierReceiveSheet(q, locationId, found.supplierId) } : null;
  });
  if (!data) notFound();
  const { order } = data;
  const ordered = new Set(order.lines.map((l) => l.supplierItemId));
  const open = order.status === "approved" || order.status === "sent";

  return (
    <SiteShell
      site={site}
      title={`Receive: ${order.supplierName}`}
      query={await searchParams}
      back={{ href: `/sites/${site.locationId}/receive`, label: "Receive" }}
    >
      {open ? (
        <ReceiveForm
          clientId={crypto.randomUUID()}
          locationId={site.locationId}
          supplierId={order.supplierId}
          orderId={order.id}
          defaultReceiver={user.email?.split("@")[0] ?? ""}
          extras={data.supplierSheet.filter((l) => !ordered.has(l.supplierItemId))}
          lines={order.lines.map((l) => ({
            supplierItemId: l.supplierItemId,
            orderLineId: l.id,
            itemName: l.itemName,
            description: l.description,
            packDescription: l.packDescription,
            qtyOrdered: l.qty,
            isCatchWeight: l.isCatchWeight,
            requiresTemperature: l.requiresTemperature,
          }))}
        />
      ) : (
        <p className="text-sm">This order has already been received or was cancelled.</p>
      )}
    </SiteShell>
  );
});
