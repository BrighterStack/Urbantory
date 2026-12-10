import { SiteShell, cardClass, sitePage } from "@/components/ui";
import { IMPORT_TEMPLATE } from "@/lib/catalog/import";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { ImportForm } from "./import-form";

export default sitePage(async function ImportPage({ params, searchParams }: PageProps<"/sites/[locationId]/items/import">) {
  const { locationId } = await params;
  const query = await searchParams;
  const { site } = await loadSite(locationId, async () => null);
  return (
    <SiteShell site={site} title="Import the catalog" query={query} back={{ href: `/sites/${site.locationId}/items`, label: "Items" }}>
      {can(site, "buyer", "manager", "admin") ? (
        <>
          <div className={`${cardClass} flex flex-col gap-2 text-sm`}>
            <p>
              Bring in items, suppliers and prices from a spreadsheet. One row per product a supplier sells. Save the spreadsheet as CSV first, or take a photo of a printed price list or order guide and it is read for you.
            </p>
            <p>
              Needed columns: <b>Item</b>, <b>Cost group</b> (food, beverage, packaging or supplies) and <b>Count unit</b>. Optional: Category, Par, Min,
              Supplier, Supplier code, Supplier description, Pack size, Units per pack, Price, Priced by (pack or weight), Storage area, On hand (becomes the item&apos;s first count).
            </p>
            <p className="opacity-70">
              Items and suppliers already here are never overwritten. Rows that do not make sense are left out and explained, so you can fix the file and
              import again. Importing the same file twice does not create doubles.
            </p>
            <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(IMPORT_TEMPLATE)}`} download="catalog-template.csv" className="underline">
              Download an example file
            </a>
          </div>
          <ImportForm locationId={site.locationId} template={IMPORT_TEMPLATE} />
        </>
      ) : (
        <p className="text-sm opacity-70">Only a buyer, manager or admin can import the catalog.</p>
      )}
    </SiteShell>
  );
});
