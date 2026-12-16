"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Icon, Mark, type IconName } from "./icons";
import { SupportMenuItem } from "./support-chat";

// The frame around every site screen: a top bar with the location switcher, a side menu on
// wide screens and a thumb-reach tab bar on phones. Runs on the phone so the current screen
// can be highlighted; it only receives links, never data.

export type NavLink = { href: string; label: string; icon: IconName; group: string; badge?: number };
export type NavSite = { id: string; name: string };

function useActive(base: string) {
  const path = usePathname();
  return (href: string) => (href === base ? path === base : path === href || path.startsWith(`${href}/`));
}

/** Top bar: which location you are in, and a menu to jump to another one on the same screen. */
export function TopBar({ site, sites, alerts, alertsHref, demo }: { site: NavSite; sites: NavSite[]; alerts: number; alertsHref: string; demo?: boolean }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  // Keep the person on the same kind of screen when they change location (Orders stays Orders).
  const section = path.split("/")[3];
  const to = (id: string) => `/sites/${id}${section ? `/${section}` : ""}`;
  const many = sites.length > 1;

  return (
    <header className="sticky top-0 z-30 bg-brand text-brand-ink shadow-sm">
      <div className="flex h-14 w-full items-center gap-2 px-3 md:px-4">
        <Link href={`/sites/${site.id}`} aria-label="Home" className="md:mr-2">
          <Mark className="h-8 w-8" />
        </Link>
        <div className="relative min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-haspopup="menu"
            className="flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-white/15"
          >
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="text-[11px] font-medium uppercase tracking-wide opacity-75">Urbantory</span>
              <span className="truncate text-base font-semibold">{site.name}</span>
            </span>
            <Icon name="chevron" className={`h-4 w-4 opacity-75 transition ${open ? "rotate-180" : ""}`} />
          </button>
          {open ? (
            <>
              <button type="button" aria-label="Close" className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)} />
              <div role="menu" className="absolute left-0 top-full z-40 mt-2 flex text-foreground max-h-[70vh] w-72 max-w-[calc(100vw-1.5rem)] flex-col overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-xl">
                <span className="px-3 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-muted">{many ? "Switch location" : "Your location"}</span>
                {sites.map((s) => (
                  <Link
                    key={s.id}
                    role="menuitem"
                    href={to(s.id)}
                    onClick={() => setOpen(false)}
                    className={`flex items-center gap-3 rounded-xl px-3 py-3 text-base ${s.id === site.id ? "bg-brand-soft font-semibold" : "hover:bg-black/5 dark:hover:bg-white/10"}`}
                  >
                    <Icon name="pin" className="h-5 w-5 text-muted" />
                    <span className="min-w-0 flex-1 truncate">{s.name}</span>
                    {s.id === site.id ? <Icon name="check" className="h-5 w-5 text-brand-text" /> : null}
                  </Link>
                ))}
                <div className="my-1 border-t border-line" />
                <Link role="menuitem" href={demo ? "/corp?demo=1" : "/corp"} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 dark:hover:bg-white/10">
                  <Icon name="grid" className="h-5 w-5 text-muted" />
                  <span className="flex flex-col leading-tight">
                    Corp view
                    <span className="text-xs text-muted">All locations side by side</span>
                  </span>
                </Link>
                <Link role="menuitem" href={demo ? "/" : "/demo"} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-black/5 dark:hover:bg-white/10">
                  <Icon name="items" className="h-5 w-5 text-muted" />
                  {demo ? "Leave demo mode" : "Demo mode"}
                </Link>
                <SupportMenuItem onOpen={() => setOpen(false)} />
                <form action="/api/auth/logout" method="post">
                  <button type="submit" className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-black/5 dark:hover:bg-white/10">
                    <Icon name="signout" className="h-5 w-5 text-muted" />
                    Sign out
                  </button>
                </form>
              </div>
            </>
          ) : null}
        </div>
        <Link href={alertsHref} aria-label={`Alerts${alerts ? `, ${alerts} open` : ""}`} className="relative rounded-lg p-2 hover:bg-white/15">
          <Icon name="alerts" className="h-6 w-6" />
          {alerts > 0 ? (
            <span className="absolute right-0 top-0 min-w-5 rounded-full bg-white px-1 text-center text-[11px] font-bold leading-5 text-black ring-2 ring-brand">{alerts > 99 ? "99+" : alerts}</span>
          ) : null}
        </Link>
      </div>
    </header>
  );
}

/** Side menu for wide screens. */
export function SideNav({ base, links }: { base: string; links: NavLink[] }) {
  const active = useActive(base);
  const groups = [...new Set(links.map((l) => l.group))];
  return (
    <nav aria-label="Site" className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-52 shrink-0 bg-surface xl:w-60 flex-col gap-4 overflow-y-auto border-r border-line px-3 py-5 md:flex">
      {groups.map((g) => (
        <div key={g} className="flex flex-col gap-0.5">
          {g ? <span className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">{g}</span> : null}
          {links
            .filter((l) => l.group === g)
            .map((l) => (
              <Link
                key={l.href}
                href={l.href}
                aria-current={active(l.href) ? "page" : undefined}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${active(l.href) ? "bg-brand-soft font-semibold text-brand-text" : "hover:bg-black/5 dark:hover:bg-white/10"}`}
              >
                <Icon name={l.icon} />
                <span className="flex-1">{l.label}</span>
                {l.badge ? <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-bold leading-5 text-white">{l.badge}</span> : null}
              </Link>
            ))}
        </div>
      ))}
    </nav>
  );
}

/** Thumb-reach tabs for phones: the daily jobs, and "More" for everything else. */
export function BottomTabs({ base, links, tabs }: { base: string; links: NavLink[]; tabs: string[] }) {
  const active = useActive(base);
  const [open, setOpen] = useState(false);
  const main = tabs.map((href) => links.find((l) => l.href === href)).filter((l): l is NavLink => Boolean(l));
  const rest = links.filter((l) => !main.includes(l));
  const groups = [...new Set(rest.map((l) => l.group))];
  const tab = "flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium";

  return (
    <>
      {open ? (
        <div className="fixed inset-0 z-40 md:hidden">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <div className="absolute inset-x-0 bottom-0 flex max-h-[80vh] flex-col gap-4 overflow-y-auto rounded-t-3xl bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl">
            <div className="flex items-center justify-between">
              <span className="text-lg font-semibold">More</span>
              <button type="button" aria-label="Close menu" onClick={() => setOpen(false)} className="rounded-lg p-2 hover:bg-black/5 dark:hover:bg-white/10">
                <Icon name="close" />
              </button>
            </div>
            {groups.map((g) => (
              <div key={g} className="flex flex-col gap-2">
                {g ? <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">{g}</span> : null}
                <div className="grid grid-cols-3 gap-2">
                  {rest
                    .filter((l) => l.group === g)
                    .map((l) => (
                      <Link
                        key={l.href}
                        href={l.href}
                        onClick={() => setOpen(false)}
                        className={`relative flex flex-col items-center gap-1.5 rounded-2xl border border-line px-2 py-3 text-center text-xs font-medium ${active(l.href) ? "bg-brand-soft text-brand-text" : ""}`}
                      >
                        <Icon name={l.icon} className="h-6 w-6" />
                        {l.label}
                        {l.badge ? <span className="absolute right-2 top-2 rounded-full bg-red-600 px-1.5 text-[11px] font-bold leading-5 text-white">{l.badge}</span> : null}
                      </Link>
                    ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        {main.map((l) => (
          <Link key={l.href} href={l.href} aria-current={active(l.href) ? "page" : undefined} className={`${tab} ${active(l.href) ? "text-brand-text" : "text-muted"}`}>
            <Icon name={l.icon} className="h-6 w-6" />
            {l.label}
          </Link>
        ))}
        {rest.length > 0 ? (
          <button type="button" onClick={() => setOpen(true)} aria-expanded={open} className={`${tab} ${rest.some((l) => active(l.href)) ? "text-brand-text" : "text-muted"}`}>
            <Icon name="more" className="h-6 w-6" />
            More
          </button>
        ) : null}
      </nav>
    </>
  );
}
