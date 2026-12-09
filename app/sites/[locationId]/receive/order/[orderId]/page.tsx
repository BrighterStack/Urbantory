import { notFound } from "next/navigation";
import { SiteShell, sitePage } from "@/components/ui";
import { getOrder } from "@/lib/data";
import { loadSite } from "@/lib/site";
import { ReceiveForm } from "../../receive-form";

export default sitePage(async function ReceiveOrderPage({
  params,
  searchParams,
}: PageProps<"/sites/[locationId]/receive/order/[orderId]">) {
  const { locationId, orderId } = await params;
  const { site, user, data: order } = await loadSite(locationId, (q) => getOrder(q, locationId, orderId));
  if (!order) notFound();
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
