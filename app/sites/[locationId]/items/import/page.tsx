import Link from "next/link";
import { SiteShell, buttonClass, cardClass, inputClass, sitePage } from "@/components/ui";
import { listDraftImports } from "@/lib/catalog/wizard-data";
import { IMPORT_TEMPLATE } from "@/lib/catalog/import";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { ImportForm } from "./import-form";
import { startWizardAction } from "./wizard-actions";

export default sitePage(async function ImportPage({ params, searchParams }: PageProps<"/sites/[locationId]/items/import">) {
  const { locationId } = await params;
  const query = await searchParams;
  const { site, data: drafts } = await loadSite(locationId, async (q, s) => (can(s, "buyer", "manager", "admin") ? listDraftImports(q, locationId) : []));
  return (
    <SiteShell site={site} title="Import the catalog" query={query} back={{ href: `/sites/${site.locationId}/items`, label: "Items" }}>
      {can(site, "buyer", "manager", "admin") ? (
        <>
          <section className={`${cardClass} flex flex-col gap-3 text-sm`}>
            <h2 className="text-base font-semibold">Step by step, from another system</h2>
            <p>
              Moving from MarketMan or a big spreadsheet? Upload it here and check it one step at a time: suppliers, kinds of item, items, pack sizes. Each step shows what is missing so
              you can fill it in. Nothing goes into the catalog until you press Import at the end.
            </p>
            {drafts.map((d) => (
              <Link key={d.id} href={`/sites/${site.locationId}/items/import/${d.id}`} className="rounded-lg border border-brand p-2.5 font-medium hover:underline">
                Carry on with the import started {new Date(d.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })} ({d.items} items ticked)
              </Link>
            ))}
            <form action={startWizardAction} className="flex flex-col gap-2">
              <input type="hidden" name="locationId" value={site.locationId} />
              <label className="flex flex-col gap-1 font-medium">
                The MarketMan files (items, prices, vendors and storage, chosen together), or one spreadsheet saved as CSV
                <input name="files" type="file" multiple required accept=".json,.csv,.tsv,.txt,application/json,text/csv" className={inputClass} />
              </label>
              <button type="submit" className={`${buttonClass} self-start`}>
                Upload and start checking
              </button>
            </form>
          </section>
          <h2 className="text-base font-semibold">Or bring in a short list straight away</h2>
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
