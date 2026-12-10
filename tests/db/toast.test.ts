import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type Queryable } from "@/lib/db";
import { pullToastMenus, runJob } from "@/lib/jobs";
import { listRecipes, saveRecipe } from "@/lib/recipes/data";
import { SETTINGS } from "@/lib/settings";
import { ToastError, applyToastPrices, getToastStatus, linkRecipeToToast, listToastMenu, parseToastMenu, syncToastMenu, type ToastFetch } from "@/lib/toast";
import { createPgTestDb, ids } from "./helpers";

// Pulling the menu and prices from Toast. The menu below is made up, in the shape Toast's
// Menus API (V2) documents; Toast itself is a stand-in.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
let conn: { query(text: string, params?: unknown[]): Promise<{ rows: Row[] }> } & Queryable;
let close: () => Promise<void>;
const site = ids.siteA;
const GUID = "11111111-2222-3333-4444-555555555555";
const manager = <T>(fn: (q: Queryable) => Promise<T>) => withUser(conn, ids.managerA, fn);
const buyer = <T>(fn: (q: Queryable) => Promise<T>) => withUser(conn, ids.buyerA, fn);

const menu = (burgerPrice: number, withShake = true) => ({
  restaurantGuid: GUID,
  lastUpdated: "ignored-here",
  menus: [
    {
      name: "Lunch",
      guid: "menu-1",
      menuGroups: [
        {
          name: "Burgers",
          guid: "grp-1",
          menuItems: [
            { name: "Classic Burger", guid: "item-burger", price: burgerPrice, pricingStrategy: "BASE_PRICE", modifierGroupReferences: [2] },
            { name: "Fries", guid: "item-fries", price: null, pricingStrategy: "SIZE_PRICE", modifierGroupReferences: [] },
          ],
          menuGroups: [{ name: "Specials", guid: "grp-2", menuItems: withShake ? [{ name: "Shake", guid: "item-shake", price: 6.5, pricingStrategy: "BASE_PRICE" }] : [] }],
        },
      ],
    },
    // The same burger on a second menu is not listed twice.
    { name: "Dinner", guid: "menu-2", menuGroups: [{ name: "Burgers", guid: "grp-1", menuItems: [{ name: "Classic Burger", guid: "item-burger", price: burgerPrice }] }] },
  ],
  modifierGroupReferences: {
    "2": { referenceId: 2, name: "Add-ons", guid: "mg-addons", modifierOptionReferences: [12, 13] },
    "3": { referenceId: 3, name: "Cheese type", guid: "mg-cheese", modifierOptionReferences: [14] },
  },
  modifierOptionReferences: {
    "12": { referenceId: 12, name: "Extra patty", guid: "mod-patty", price: 4, pricingStrategy: "BASE_PRICE", modifierGroupReferences: [] },
    // An option that opens another group, which points back: must not loop.
    "13": { referenceId: 13, name: "Add cheese", guid: "mod-cheese", price: 1.5, modifierGroupReferences: [3] },
    "14": { referenceId: 14, name: "Cheddar", guid: "mod-cheddar", price: null, pricingStrategy: "GROUP_PRICE", modifierGroupReferences: [2] },
  },
});

const toast = (stamp: string, body: unknown, calls = { menus: 0 }): ToastFetch & { calls: { menus: number } } => ({
  calls,
  metadata: async () => ({ restaurantGuid: GUID, lastUpdated: stamp }),
  menus: async () => {
    calls.menus += 1;
    return body;
  },
});

beforeAll(async () => {
  const db = await createPgTestDb();
  conn = db.conn as unknown as typeof conn;
  close = db.close;
  await conn.query(`update location set toast_restaurant_guid = $2 where id = $1`, [site, GUID]);
}, 60_000);
afterAll(async () => close?.());

describe("reading Toast's menu", () => {
  it("lists each item and modifier once, with where it sits and its price", () => {
    const rows = parseToastMenu(menu(12.5));
    expect(rows.map((r) => `${r.kind}:${r.name}`)).toEqual([
      "menu_item:Classic Burger",
      "modifier:Extra patty",
      "modifier:Add cheese",
      "modifier:Cheddar",
      "menu_item:Fries",
      "menu_item:Shake",
    ]);
    expect(rows.find((r) => r.guid === "item-burger")).toEqual({ kind: "menu_item", guid: "item-burger", name: "Classic Burger", groupName: "Lunch › Burgers", price: 12.5, pricingStrategy: "BASE_PRICE" });
    expect(rows.find((r) => r.guid === "item-shake")?.groupName).toBe("Lunch › Burgers › Specials");
    expect(rows.find((r) => r.guid === "mod-patty")).toMatchObject({ groupName: "Add-ons", price: 4 });
    // No single price: left empty rather than guessed.
    expect(rows.find((r) => r.guid === "item-fries")).toMatchObject({ price: null, pricingStrategy: "SIZE_PRICE" });
    expect(rows.find((r) => r.guid === "mod-cheddar")).toMatchObject({ groupName: "Cheese type", price: null });
  });

  it("makes nothing of an answer that is not a menu", () => {
    expect(parseToastMenu(null)).toEqual([]);
    expect(parseToastMenu({ menus: "nope" })).toEqual([]);
    expect(parseToastMenu({ menus: [{ menuGroups: [{ menuItems: [{ name: "No id" }, { guid: "x" }, 7] }] }] })).toEqual([]);
  });

  it("the connection settings are checked on the way in", () => {
    const check = (name: string, v: string) => SETTINGS.find((s) => s.name === name)!.check(v);
    expect(check("TOAST_API_HOST", "https://toast-api.example.test")).toBeNull();
    expect(check("TOAST_API_HOST", "http://toast-api.example.test")).toBeTruthy();
    expect(check("TOAST_API_HOST", "https://toast-api.example.test/menus")).toBeTruthy();
    expect(check("TOAST_CLIENT_SECRET", "short")).toBeTruthy();
  });
});

describe("pulling the menu into a site", () => {
  let recipeId: string;

  it("the first pull stores items and modifiers; everyone at the site can read them, nobody can write them", async () => {
    const r = await syncToastMenu(conn, site, GUID, toast("v1", menu(12.5)));
    expect(r).toEqual({ changed: true, items: 3, modifiers: 3, pricesUpdated: 0 });
    expect(await buyer((q) => getToastStatus(q, site))).toMatchObject({ restaurantGuid: GUID, items: 3, modifiers: 3 });
    expect((await buyer((q) => listToastMenu(q, site))).length).toBe(6);
    expect((await withUser(conn, ids.buyerB, (q) => listToastMenu(q, site))).length).toBe(0); // another site sees none of it
    await expect(manager((q) => q.query(`update toast_menu_item set price = 1 where location_id = $1`, [site]))).rejects.toThrow();
    await expect(manager((q) => q.query(`insert into toast_menu_item (location_id, kind, toast_guid, name) values ($1, 'menu_item', 'fake', 'Fake')`, [site]))).rejects.toThrow();
  });

  it("when Toast says nothing changed, the menu is not downloaded again", async () => {
    const t = toast("v1", menu(99));
    expect((await syncToastMenu(conn, site, GUID, t)).changed).toBe(false);
    expect(t.calls.menus).toBe(0);
    expect((await buyer((q) => listToastMenu(q, site))).find((m) => m.guid === "item-burger")?.price).toBe(12.5);
  });

  it("a manager ties a recipe to a Toast item and it takes Toast's price; a buyer cannot", async () => {
    recipeId = (await manager((q) => saveRecipe(q, site, { name: "Classic Burger", isSubRecipe: false, yieldQty: 1, yieldUnit: "", menuPrice: 10, active: true })))!;
    const burger = (await manager((q) => listToastMenu(q, site))).find((m) => m.guid === "item-burger")!;
    await expect(buyer((q) => linkRecipeToToast(q, site, recipeId, burger.id))).rejects.toThrow();
    expect(await manager((q) => linkRecipeToToast(q, site, recipeId, burger.id))).toBe(true);
    expect(await manager((q) => applyToastPrices(q, site, recipeId))).toBe(1);
    expect((await manager((q) => listRecipes(q, site))).find((r) => r.id === recipeId)?.menuPrice).toBe(12.5);
    expect((await manager((q) => listToastMenu(q, site))).find((m) => m.guid === "item-burger")).toMatchObject({ recipeId, recipeName: "Classic Burger" });
  });

  it("a price change in Toast reaches the recipe; an item taken off the menu is kept but marked off", async () => {
    const r = await syncToastMenu(conn, site, GUID, toast("v2", menu(13.25, false)));
    expect(r).toEqual({ changed: true, items: 2, modifiers: 3, pricesUpdated: 1 });
    expect((await manager((q) => listRecipes(q, site))).find((x) => x.id === recipeId)?.menuPrice).toBe(13.25);
    const shake = (await manager((q) => listToastMenu(q, site))).find((m) => m.guid === "item-shake")!;
    expect(shake.active).toBe(false);
    // Back on the menu: switched on again, not duplicated.
    await syncToastMenu(conn, site, GUID, toast("v3", menu(13.25, true)));
    const all = await manager((q) => listToastMenu(q, site));
    expect(all.filter((m) => m.guid === "item-shake")).toHaveLength(1);
    expect(all.find((m) => m.guid === "item-shake")?.active).toBe(true);
  });

  it("an empty answer from Toast changes nothing", async () => {
    await expect(syncToastMenu(conn, site, GUID, toast("v4", { menus: [] }))).rejects.toThrow(ToastError);
    expect((await manager((q) => listToastMenu(q, site))).filter((m) => m.active)).toHaveLength(6);
  });

  it("untying leaves the price as it was, for the manager to change", async () => {
    expect(await manager((q) => linkRecipeToToast(q, site, recipeId, null))).toBe(true);
    expect((await manager((q) => listToastMenu(q, site))).find((m) => m.guid === "item-burger")?.recipeId).toBeNull();
    expect((await manager((q) => listRecipes(q, site))).find((x) => x.id === recipeId)?.menuPrice).toBe(13.25);
  });
});

describe("the hourly Toast job", () => {
  it("pulls every site that has a restaurant ID, and one failing site does not stop the rest", async () => {
    await conn.query(`update location set toast_restaurant_guid = '99999999-2222-3333-4444-555555555555' where id = $1`, [ids.siteB]);
    const note = await pullToastMenus(conn, {
      metadata: async (guid) => ({ lastUpdated: guid === GUID ? "v9" : "b1" }),
      menus: async (guid) => {
        if (guid !== GUID) throw new ToastError("Toast does not let this connection see that restaurant.");
        return menu(14);
      },
    });
    expect(note).toContain("Site A: 3 items, 3 modifiers");
    expect(note).toContain("Site B: Toast does not let this connection see that restaurant.");
  });

  it("says so plainly when Toast is not connected", async () => {
    expect(await runJob(conn, "toast", ids.managerA)).toEqual({ ok: true, detail: "Toast is not connected yet, so nothing was pulled." });
  });
});
