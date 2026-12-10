import type { Queryable } from "./db";
import { getSetting } from "./settings";

// Toast (the tills): pulls each site's published menu - items, modifiers and their prices -
// so recipes can be tied to what is sold and show food cost against the real menu price.
// Read-only: this app never changes anything in Toast.

export type ToastRow = {
  kind: "menu_item" | "modifier";
  guid: string;
  name: string;
  groupName: string | null;
  /** Empty when Toast works the price out another way (by size, by time, or set at the till). */
  price: number | null;
  pricingStrategy: string | null;
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown, max = 200): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const price = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 100000 ? Math.round(v * 100) / 100 : null);

/**
 * Flattens Toast's published menu (Menus API V2) into one row per menu item and one per
 * modifier option. The same item can sit in several menus; it is kept once, under the first
 * place it appears. Modifier groups and options are looked up by reference number, as Toast
 * lays them out. Anything unexpected in the data is skipped, never guessed at.
 */
export function parseToastMenu(body: unknown): ToastRow[] {
  const root = obj(body);
  if (!root) return [];
  const groupsById = obj(root.modifierGroupReferences) ?? {};
  const optionsById = obj(root.modifierOptionReferences) ?? {};
  const seen = new Set<string>();
  const out: ToastRow[] = [];
  const doneGroups = new Set<string>();

  const add = (kind: ToastRow["kind"], o: Obj, groupName: string | null) => {
    const guid = text(o.guid, 80);
    const name = text(o.name);
    if (!guid || !name || seen.has(`${kind}:${guid}`)) return;
    seen.add(`${kind}:${guid}`);
    out.push({ kind, guid, name, groupName, price: price(o.price), pricingStrategy: text(o.pricingStrategy, 40) || null });
  };

  // Modifier groups can nest (an option can open another group), so each group is walked once.
  const walkModifierGroups = (refs: unknown) => {
    for (const ref of list(refs)) {
      const key = String(ref);
      if (doneGroups.has(key)) continue;
      doneGroups.add(key);
      const group = obj(groupsById[key]);
      if (!group) continue;
      for (const optionRef of list(group.modifierOptionReferences)) {
        const option = obj(optionsById[String(optionRef)]);
        if (!option) continue;
        add("modifier", option, text(group.name) || null);
        walkModifierGroups(option.modifierGroupReferences);
      }
    }
  };

  const walkGroup = (group: Obj, path: string, depth: number) => {
    if (depth > 8) return;
    const here = [path, text(group.name)].filter(Boolean).join(" › ");
    for (const raw of list(group.menuItems)) {
      const item = obj(raw);
      if (!item) continue;
      add("menu_item", item, here || null);
      walkModifierGroups(item.modifierGroupReferences);
    }
    for (const sub of list(group.menuGroups)) {
      const g = obj(sub);
      if (g) walkGroup(g, here, depth + 1);
    }
  };

  for (const raw of list(root.menus)) {
    const menu = obj(raw);
    if (!menu) continue;
    for (const sub of list(menu.menuGroups)) {
      const g = obj(sub);
      if (g) walkGroup(g, text(menu.name), 0);
    }
  }
  return out;
}

// ---- talking to Toast --------------------------------------------------------------------

export type ToastAccess = { host: string; clientId: string; clientSecret: string };

/** The Toast connection, or null when it is not fully set. The address must be https. */
export async function toastAccess(): Promise<ToastAccess | null> {
  const host = ((await getSetting("TOAST_API_HOST")) ?? "").replace(/\/+$/, "");
  const clientId = (await getSetting("TOAST_CLIENT_ID")) ?? "";
  const clientSecret = (await getSetting("TOAST_CLIENT_SECRET")) ?? "";
  return /^https:\/\/[a-z0-9.-]+$/i.test(host) && clientId && clientSecret ? { host, clientId, clientSecret } : null;
}

type Token = { value: string; expiresAt: number; for: string };
const shared = globalThis as unknown as { __urbantoryToastToken?: Token };

/** One sign-in token is shared by every site and kept until a minute before it runs out, as Toast asks. */
export async function toastToken(access: ToastAccess, fresh = false): Promise<string> {
  const cached = shared.__urbantoryToastToken;
  const owner = `${access.host}|${access.clientId}`;
  if (!fresh && cached && cached.for === owner && Date.now() < cached.expiresAt - 60_000) return cached.value;
  const res = await fetch(`${access.host}/authentication/v1/authentication/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId: access.clientId, clientSecret: access.clientSecret, userAccessType: "TOAST_MACHINE_CLIENT" }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  if (!res.ok) throw new ToastError(res.status === 401 || res.status === 403 ? "Toast refused the client ID or secret." : `Toast sign-in failed (${res.status}).`);
  const token = obj(obj(await res.json().catch(() => null))?.token);
  const value = text(token?.accessToken, 8000);
  const seconds = typeof token?.expiresIn === "number" ? token.expiresIn : 0;
  if (!value || seconds <= 0) throw new ToastError("Toast's sign-in answer was not understood.");
  shared.__urbantoryToastToken = { value, expiresAt: Date.now() + seconds * 1000, for: owner };
  return value;
}

/** A problem with a plain reason that is safe to show (never carries a key). */
export class ToastError extends Error {}

async function toastGet(access: ToastAccess, restaurantGuid: string, path: string): Promise<unknown> {
  const call = async (token: string) =>
    fetch(`${access.host}${path}`, {
      headers: { Authorization: `Bearer ${token}`, "Toast-Restaurant-External-ID": restaurantGuid },
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
  let res = await call(await toastToken(access));
  // An out-of-date token: sign in again once.
  if (res.status === 401) res = await call(await toastToken(access, true));
  if (res.status === 404) throw new ToastError("Toast has no published menu for this restaurant.");
  if (res.status === 403) throw new ToastError("Toast does not let this connection see that restaurant. Check the restaurant ID and the connection's access.");
  if (res.status === 429) throw new ToastError("Toast asked us to slow down. It will be tried again later.");
  if (!res.ok) throw new ToastError(`Toast answered with an error (${res.status}).`);
  return res.json();
}

export type ToastFetch = { metadata: (guid: string) => Promise<unknown>; menus: (guid: string) => Promise<unknown> };

export function liveToast(access: ToastAccess): ToastFetch {
  return { metadata: (guid) => toastGet(access, guid, "/menus/v2/metadata"), menus: (guid) => toastGet(access, guid, "/menus/v2/menus") };
}

// ---- storing ---------------------------------------------------------------------------

export type SyncResult = { changed: boolean; items: number; modifiers: number; pricesUpdated: number };

/**
 * Brings one site's stored menu in line with Toast. Asks Toast first whether the menu changed
 * since last time (Toast's own advice) and only downloads it when it has, or when `force` is set.
 * Things no longer on the menu are kept but marked off, so recipe links are not lost.
 * A recipe tied to a menu item takes that item's price as its menu price.
 */
export async function syncToastMenu(q: Queryable, locationId: string, restaurantGuid: string, toast: ToastFetch, force = false): Promise<SyncResult> {
  const stamp = text(obj(await toast.metadata(restaurantGuid))?.lastUpdated, 60);
  const held = ((await q.query(`select toast_menu_updated as held from location where id = $1`, [locationId])).rows[0] as { held: string | null } | undefined)?.held ?? null;
  if (!force && stamp && stamp === held) {
    await q.query(`update location set toast_synced_at = now() where id = $1`, [locationId]);
    return { changed: false, items: 0, modifiers: 0, pricesUpdated: 0 };
  }
  const rows = parseToastMenu(await toast.menus(restaurantGuid));
  // An empty answer is far more likely a hiccup than a restaurant that deleted its whole menu: change nothing.
  if (rows.length === 0) throw new ToastError("Toast returned an empty menu, so nothing was changed.");

  for (const r of rows) {
    await q.query(
      `insert into toast_menu_item (location_id, kind, toast_guid, name, group_name, price, pricing_strategy, active)
       values ($1, $2::public.toast_link_kind, $3, $4, $5, $6, $7, true)
       on conflict (location_id, kind, toast_guid) do update
         set name = excluded.name, group_name = excluded.group_name, price = excluded.price,
             pricing_strategy = excluded.pricing_strategy, active = true, updated_at = now()
       where (toast_menu_item.name, toast_menu_item.group_name, toast_menu_item.price, toast_menu_item.pricing_strategy, toast_menu_item.active)
             is distinct from (excluded.name, excluded.group_name, excluded.price, excluded.pricing_strategy, true)`,
      [locationId, r.kind, r.guid, r.name, r.groupName, r.price, r.pricingStrategy],
    );
  }
  await q.query(
    `update toast_menu_item set active = false, updated_at = now()
     where location_id = $1 and active and not ((kind::text || ':' || toast_guid) = any($2::text[]))`,
    [locationId, rows.map((r) => `${r.kind}:${r.guid}`)],
  );
  const pricesUpdated = await applyToastPrices(q, locationId);
  await q.query(`update location set toast_menu_updated = $2, toast_synced_at = now() where id = $1`, [locationId, stamp || null]);
  return { changed: true, items: rows.filter((r) => r.kind === "menu_item").length, modifiers: rows.filter((r) => r.kind === "modifier").length, pricesUpdated };
}

/** A recipe tied to a Toast item or modifier takes its price, when Toast gives one. Returns how many changed. */
export async function applyToastPrices(q: Queryable, locationId: string, recipeId: string | null = null): Promise<number> {
  const res = await q.query(
    `update recipe r set menu_price = t.price
     from recipe_toast_link k join toast_menu_item t on t.location_id = k.location_id and t.kind = k.kind and t.toast_guid = k.toast_guid
     where k.recipe_id = r.id and r.location_id = $1 and ($2::uuid is null or r.id = $2)
       and not r.is_sub_recipe and t.active and t.price is not null and r.menu_price is distinct from t.price
     returning r.id`,
    [locationId, recipeId],
  );
  return res.rows.length;
}

// ---- reading and linking (as the signed-in person) ---------------------------------------

export type ToastMenuRow = {
  id: string;
  kind: "menu_item" | "modifier";
  guid: string;
  name: string;
  groupName: string | null;
  price: number | null;
  pricingStrategy: string | null;
  active: boolean;
  recipeId: string | null;
  recipeName: string | null;
};

export async function listToastMenu(q: Queryable, locationId: string): Promise<ToastMenuRow[]> {
  return (
    await q.query(
      `select t.id, t.kind::text as kind, t.toast_guid as guid, t.name, t.group_name as "groupName", t.price::float8 as price,
              t.pricing_strategy as "pricingStrategy", t.active, r.id as "recipeId", r.name as "recipeName"
       from toast_menu_item t
       left join recipe_toast_link k on k.location_id = t.location_id and k.kind = t.kind and k.toast_guid = t.toast_guid
       left join recipe r on r.id = k.recipe_id
       where t.location_id = $1
       order by t.active desc, t.kind, t.group_name nulls last, t.name`,
      [locationId],
    )
  ).rows as ToastMenuRow[];
}

export type ToastStatus = { restaurantGuid: string | null; syncedAt: string | null; items: number; modifiers: number };

export async function getToastStatus(q: Queryable, locationId: string): Promise<ToastStatus> {
  return (
    await q.query(
      `select l.toast_restaurant_guid as "restaurantGuid",
              to_char(l.toast_synced_at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "syncedAt",
              (select count(*)::int from toast_menu_item t where t.location_id = l.id and t.active and t.kind = 'menu_item') as items,
              (select count(*)::int from toast_menu_item t where t.location_id = l.id and t.active and t.kind = 'modifier') as modifiers
       from location l where l.id = $1`,
      [locationId],
    )
  ).rows[0] as ToastStatus;
}

/**
 * Ties a recipe to what it is sold as in Toast (or unties it, with an empty id). One Toast item
 * belongs to one recipe. The database only lets a manager or admin do this.
 */
export async function linkRecipeToToast(q: Queryable, locationId: string, recipeId: string, toastMenuItemId: string | null): Promise<boolean> {
  await q.query(`delete from recipe_toast_link where location_id = $1 and recipe_id = $2`, [locationId, recipeId]);
  if (!toastMenuItemId) return true;
  const res = await q.query(
    `insert into recipe_toast_link (location_id, recipe_id, kind, toast_guid)
     select t.location_id, $2, t.kind, t.toast_guid from toast_menu_item t where t.location_id = $1 and t.id = $3
     on conflict (location_id, kind, toast_guid) do update set recipe_id = excluded.recipe_id
     returning id`,
    [locationId, recipeId, toastMenuItemId],
  );
  return res.rows.length > 0;
}
