import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { listRoles, withUser, type Queryable } from "@/lib/db";
import { createTestDb, ids } from "./helpers";

let db: PGlite;
let conn: Queryable;

beforeAll(async () => {
  db = await createTestDb();
  conn = { query: (text, params) => db.query(text, params as never[]) };
}, 60_000);

describe("withUser: the app's database access runs with the security rules on", () => {
  it("lists only the signed-in person's own roles", async () => {
    const roles = await withUser(conn, ids.buyerA, listRoles);
    expect(roles).toEqual([{ locationId: ids.siteA, locationName: "Site A", role: "buyer", isDemo: false }]);
  });

  it("someone with no role gets nothing", async () => {
    const stranger = "00000000-0000-0000-0000-00000000ffff";
    expect(await withUser(conn, stranger, listRoles)).toEqual([]);
    const items = await withUser(conn, stranger, (q) => q.query("select * from item"));
    expect(items.rows).toEqual([]);
  });

  it("cannot read another site's data even with a query that asks for everything", async () => {
    const res = await withUser(conn, ids.buyerB, (q) => q.query("select name from item"));
    expect(res.rows).toEqual([{ name: "Test Cups" }]);
  });

  it("goes back to normal afterwards, including after an error", async () => {
    await expect(
      withUser(conn, ids.counterA, (q) =>
        q.query("insert into item (location_id, name, cost_group) values ($1, 'x', 'food')", [ids.siteA]),
      ),
    ).rejects.toThrow(/row-level security/);
    const who = await db.query<{ role: string; sub: string }>(
      "select current_user as role, coalesce(current_setting('request.jwt.claim.sub', true), '') as sub",
    );
    expect(who.rows[0]).toEqual({ role: "postgres", sub: "" });
  });

  it("refuses anything that is not a user id", async () => {
    await expect(withUser(conn, "'; drop table item; --", listRoles)).rejects.toThrow(/Invalid user id/);
  });
});
