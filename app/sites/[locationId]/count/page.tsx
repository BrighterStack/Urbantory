import Link from "next/link";
import { WaitingCounts } from "@/components/count-form";
import { KeepCountsOffline } from "@/components/offline-counts";
import { Empty, SiteShell, cardClass, secondaryButtonClass, sitePage } from "@/components/ui";
import { isWeeklyCountDay, listAreas } from "@/lib/data";
import { can } from "@/lib/db";
import { loadSite } from "@/lib/site";
import { closeMonthAction } from "./actions";

export default sitePage(async function CountPage({ params, searchParams }: PageProps<"/sites/[locationId]/count">) {
  const { locationId } = await params;
  const { site, data: loaded } = await loadSite(locationId, async (q) => ({ areas: await listAreas(q, locationId), weekly: await isWeeklyCountDay(q, locationId) }));
  const areas = loaded.areas.filter((a) => a.active);
  const toCount = areas.filter((a) => a.itemCount > 0);
  const left = toCount.filter((a) => !a.countedToday);
  const canCount = can(site, "counter", "manager", "admin");

  return (
    <SiteShell site={site} title="Count" query={await searchParams}>
      <WaitingCounts />
      {loaded.weekly && toCount.length > 0 ? (
        <p className={`rounded-lg p-3 text-sm font-medium ${left.length ? "bg-amber-500/15 text-amber-900 dark:text-amber-200" : "bg-green-600/10 text-green-800 dark:text-green-300"}`}>
          {left.length
            ? `Today is the weekly full count. Every area gets counted: ${toCount.length - left.length} of ${toCount.length} done. Still to count: ${left.map((a) => a.name).join(", ")}.`
            : "Weekly full count done. Every area has been counted today."}
        </p>
      ) : null}
      {canCount ? (
        <KeepCountsOffline pages={areas.filter((a) => a.itemCount > 0).map((a) => `/sites/${site.locationId}/count/${a.id}`)} />
      ) : null}
      {!canCount ? <p className="text-sm opacity-70">Only a counter, manager or admin can record counts.</p> : null}
      {areas.length === 0 ? <Empty>No storage areas yet. Add them under Areas, then place items in them.</Empty> : null}
      <ul className="flex flex-col gap-2">
        {areas.map((a) => {
          const inner = (
            <>
              <span className="flex flex-col">
                <span className="text-lg font-medium">{a.name}</span>
                <span className="text-sm opacity-70">
                  {a.itemCount} item{a.itemCount === 1 ? "" : "s"}
                  {a.lastCountedAt ? ` · last counted ${a.lastCountedAt}` : " · never counted"}
                </span>
              </span>
              <span className={`text-sm font-semibold ${a.countedToday ? "text-green-700 dark:text-green-400" : ""}`}>
                {a.countedToday ? "Done today" : canCount && a.itemCount > 0 ? "Count →" : ""}
              </span>
            </>
          );
          const className = `${cardClass} flex items-center justify-between gap-3`;
          return (
            <li key={a.id}>
              {canCount && a.itemCount > 0 ? (
                <Link href={`/sites/${site.locationId}/count/${a.id}`} className={`${className} hover:bg-black/5 dark:hover:bg-white/10`}>
                  {inner}
                </Link>
              ) : (
                <div className={className}>{inner}</div>
              )}
            </li>
          );
        })}
      </ul>
      {can(site, "manager", "admin") && areas.some((a) => a.itemCount > 0) ? (
        <form action={closeMonthAction} className={`${cardClass} flex flex-col gap-2`}>
          <input type="hidden" name="locationId" value={site.locationId} />
          <h2 className="font-semibold">Month-end count</h2>
          <p className="text-sm opacity-70">
            When every area has been counted today, sign off to make today&apos;s counts the month-end count. They are then locked
            and cannot be changed; a correction is a new count.
          </p>
          <button type="submit" className={secondaryButtonClass}>
            Sign off and lock today&apos;s counts
          </button>
        </form>
      ) : null}
    </SiteShell>
  );
});
