// Small line icons drawn here, so the app needs no icon library. Safe to use on the phone side.

const PATHS = {
  home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  count: "M9 3h6v3H9z M9 4.5H5V21h14V4.5h-4 M9 14l2 2 4-4",
  orders: "M3 4h2l2.5 11h10L20 7H6.5 M9 19.5h.01 M17 19.5h.01",
  receive: "M2 6h11v10H2z M13 9h4l4 4v3h-8 M6.5 19.5h.01 M17.5 19.5h.01",
  invoices: "M6 3h8l4 4v14H6z M14 3v4h4 M9 12h6 M9 16h6",
  foodcost: "M2 20h20 M5 20V11 M11 20V5 M17 20v-7",
  recipes: "M5 4h13v16H5z M9 4v16 M12 8h3 M12 12h3",
  credits: "M4 12a8 8 0 1 0 3-6.2 M4 4v5h5",
  alerts: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z M10 21h4",
  items: "M3 8l9-5 9 5v8l-9 5-9-5z M3 8l9 5 9-5 M12 13v8",
  suppliers: "M4 9l1-5h14l1 5 M4 9v11h16V9 M4 9h16 M9 20v-6h6v6",
  areas: "M4 4h16v16H4z M4 10h16 M4 15h16 M12 4v6",
  manage: "M4 6h10 M18 6h2 M4 12h4 M12 12h8 M4 18h12 M16 4v4 M10 10v4 M18 16v4",
  more: "M5 12h.01 M12 12h.01 M19 12h.01",
  chevron: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  check: "M5 12l5 5 9-10",
  pin: "M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  signout: "M10 4H5v16h5 M14 8l4 4-4 4 M18 12H9",
  grid: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
  close: "M6 6l12 12 M18 6L6 18",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "h-5 w-5" }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${className}`}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Urbantory's mark: a crate in Bun's black and yellow, with a dot of Bao's red. */
export function Mark({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <span className={`relative inline-flex items-center justify-center rounded-xl bg-[#0a0a0a] text-bun ${className}`}>
      <Icon name="items" className="h-[60%] w-[60%]" />
      <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface bg-bao" />
    </span>
  );
}
