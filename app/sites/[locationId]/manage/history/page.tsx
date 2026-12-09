import Link from "next/link";
import { Empty, SiteShell, cardClass, sitePage } from "@/components/ui";
import { can, listChanges, listSiteRoles, type ChangeRow } from "@/lib/db";
import { loadSite } from "@/lib/site";

// Who changed what, and when. The database records every change by itself and only shows this to
// managers and admins.

const THING: Record<string, string> = {
  item: "Item",
  item_unit: "Item unit",
  item_storage: "Item storage",
  supplier: "Supplier",
  supplier_item: "Supplier product",
  storage_area: "Storage area",
  purchase_order: "Order",
  purchase_order_line: "Order line",
  receipt: "Delivery",
  receipt_line: "Delivery line",
  invoice: "Invoice",
  invoice_line: "Invoice line",
  credit: "Credit",
  stock_count: "Count",
  stock_count_line: "Count line",
  recipe: "Recipe",
  recipe_line: "Recipe ingredient",
  location: "Site settings",
  user_role: "Role",
  sales_day: "Sales",
};
const VERB = { insert: "added", update: "changed", delete: "removed" } as const;
const SKIP = new Set(["id", "location_id", "created_at", "updated_at", "bytes"]);
const NAME_KEYS = ["name", "description", "raw_description", "invoice_number", "receiver_name", "role", "email", "business_date", "unit"];

const show = (v: unknown) => {
  if (v === null || v === undefined || v === "") return "empty";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
};

function describe(c: ChangeRow): string[] {
  const row = c.newRow ?? c.oldRow ?? {};
  if (c.action !== "update" || !c.oldRow || !c.newRow) {
    const key = NAME_KEYS.find((k) => row[k] != null && row[k] !== "");
    return key ? [show(row[key])] : [];
  }
  const out: string[] = [];
  for (const key of Object.keys(c.newRow)) {
    if (SKIP.has(key) || JSON.stringify(c.oldRow[key]) === JSON.stringify(c.newRow[key])) continue;
    out.push(`${key.replaceAll("_", " ")}: ${show(c.oldRow[key])} → ${show(c.newRow[key])}`);
  }
  return out.slice(0, 6);
}

export default sitePage(async function HistoryPage({ params, searchParams }: PageProps<"/sites/[locationId]/manage/history">) {
  const { locationId } = await params;
  const query = await searchParams;
  const table = typeof query.table === "string" && THING[query.table] ? query.table : null;
  const { site, data } = await loadSite(locationId, async (q, s) => ({
    changes: can(s, "manager", "admin") ? await listChanges(q, locationId, table) : [],
    people: s.isAdmin ? await listSiteRoles(q, locationId) : [],
  }));
  const base = `/sites/${site.locationId}/manage/history`;
  const who = (id: string | null) => {
    if (!id) return "the system";
    return data.people.find((p) => p.userId === id)?.email ?? `account ${id.slice(0, 8)}`;
  };

  return (
    <SiteShell site={site} title="Change history" query={query} back={{ href: `/sites/${site.locationId}/manage`, label: "Manage" }}>
      {!can(site, "manager", "admin") ? <p className="text-sm opacity-70">Only a manager or admin can see the change history.</p> : null}
      <nav className="flex flex-wrap gap-2 text-sm">
        <Link href={base} className={`underline ${table ? "opacity-70" : "font-semibold"}`}>
          Everything
        </Link>
        {["item", "supplier_item", "purchase_order", "receipt", "invoice", "stock_count", "recipe", "user_role", "location"].map((t) => (
          <Link key={t} href={`${base}?table=${t}`} className={`underline ${table === t ? "font-semibold" : "opacity-70"}`}>
            {THING[t]}
          </Link>
        ))}
      </nav>
      {data.changes.length === 0 && can(site, "manager", "admin") ? <Empty>No changes recorded yet.</Empty> : null}
      <ul className="flex flex-col gap-2">
        {data.changes.map((c) => (
          <li key={c.id} className={`${cardClass} flex flex-col gap-1`}>
            <div className="flex items-start justify-between gap-3">
              <span className="font-medium">
                {THING[c.table] ?? c.table} {VERB[c.action]}
              </span>
              <span className="shrink-0 text-xs opacity-60">{c.changedAt}</span>
            </div>
            <span className="text-xs opacity-70">by {who(c.changedBy)}</span>
            {describe(c).map((line) => (
              <span key={line} className="break-words text-sm">
                {line}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {data.changes.length === 200 ? <p className="text-xs opacity-60">Showing the latest 200 changes.</p> : null}
    </SiteShell>
  );
});
