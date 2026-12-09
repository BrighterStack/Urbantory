import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { claimRoles, getSite, grantRole, listRoles, listSiteRoles, renameSite, revokeRole, withUser, type Queryable } from "@/lib/db";
import { createTestDb, ids } from "./helpers";

let db: PGlite;
let conn: Queryable;

const adminA = "00000000-0000-0000-0000-00000000a009";
const newHire = "00000000-0000-0000-0000-00000000a777";
const impostor = "00000000-0000-0000-0000-00000000e666";

beforeAll(async () => {
  db = await createTestDb();
  conn = { query: (text, params) => db.query(text, params as never[]) };
  await db.query(`insert into user_role (location_id, user_id, email, role) values ($1, $2, 'admin@site-a.test', 'admin')`, [
    ids.siteA,
    adminA,
  ]);
}, 60_000);

describe("giving roles by email", () => {
  it("an admin can give a role to someone who has never signed in; it waits and grants nothing yet", async () => {
    await withUser(conn, adminA, (q) => grantRole(q, ids.siteA, "newhire@example.com", "receiver"));
    const roles = await withUser(conn, adminA, (q) => listSiteRoles(q, ids.siteA));
    const pending = roles.find((r) => r.email === "newhire@example.com");
    expect(pending).toMatchObject({ role: "receiver", pending: true, userId: null });
    expect(await withUser(conn, newHire, listRoles)).toEqual([]);
  });

  it("giving the same role twice does nothing the second time", async () => {
    await withUser(conn, adminA, (q) => grantRole(q, ids.siteA, "newhire@example.com", "receiver"));
    const roles = await withUser(conn, adminA, (q) => listSiteRoles(q, ids.siteA));
    expect(roles.filter((r) => r.email === "newhire@example.com")).toHaveLength(1);
  });

  it("someone who registered that email but never proved it is theirs gets nothing", async () => {
    await claimRoles(conn, { id: impostor, email: "newhire@example.com", emailConfirmed: false });
    expect(await withUser(conn, impostor, listRoles)).toEqual([]);
  });

  it("the role goes live when the real person signs in with a confirmed email", async () => {
    await claimRoles(conn, { id: newHire, email: "newhire@example.com", emailConfirmed: true });
    expect(await withUser(conn, newHire, listRoles)).toEqual([
      { locationId: ids.siteA, locationName: "Site A", role: "receiver", isDemo: false },
    ]);
    // Running it again changes nothing.
    await claimRoles(conn, { id: newHire, email: "newhire@example.com", emailConfirmed: true });
    expect(await withUser(conn, newHire, listRoles)).toHaveLength(1);
  });

  it("a second role for a known person is live at once", async () => {
    await withUser(conn, adminA, (q) => grantRole(q, ids.siteA, "newhire@example.com", "counter"));
    const mine = await withUser(conn, newHire, listRoles);
    expect(mine.map((r) => r.role).sort()).toEqual(["counter", "receiver"]);
  });

  it("someone who is not an admin cannot give roles, and an admin cannot give roles at another site", async () => {
    await expect(withUser(conn, ids.managerA, (q) => grantRole(q, ids.siteA, "x@example.com", "admin"))).rejects.toThrow(
      /row-level security/,
    );
    await expect(withUser(conn, newHire, (q) => grantRole(q, ids.siteA, "newhire@example.com", "admin"))).rejects.toThrow(
      /row-level security/,
    );
    await expect(withUser(conn, adminA, (q) => grantRole(q, ids.siteB, "x@example.com", "buyer"))).rejects.toThrow(
      /row-level security/,
    );
  });
});

describe("removing roles", () => {
  it("an admin can remove a role; a non-admin cannot", async () => {
    const roles = await withUser(conn, adminA, (q) => listSiteRoles(q, ids.siteA));
    const counter = roles.find((r) => r.email === "newhire@example.com" && r.role === "counter")!;
    expect(await withUser(conn, ids.managerA, (q) => revokeRole(q, ids.siteA, counter.id))).toBe(false);
    expect(await withUser(conn, adminA, (q) => revokeRole(q, ids.siteA, counter.id))).toBe(true);
  });

  it("the last admin of a site cannot be removed, even by themselves", async () => {
    const roles = await withUser(conn, adminA, (q) => listSiteRoles(q, ids.siteA));
    const admin = roles.find((r) => r.role === "admin")!;
    await expect(withUser(conn, adminA, (q) => revokeRole(q, ids.siteA, admin.id))).rejects.toThrow(/at least one admin/);
  });

  it("a pending admin does not count as an admin who can sign in", async () => {
    await withUser(conn, adminA, (q) => grantRole(q, ids.siteA, "future-admin@example.com", "admin"));
    const roles = await withUser(conn, adminA, (q) => listSiteRoles(q, ids.siteA));
    const admin = roles.find((r) => r.role === "admin" && !r.pending)!;
    await expect(withUser(conn, adminA, (q) => revokeRole(q, ids.siteA, admin.id))).rejects.toThrow(/at least one admin/);
  });
});

describe("site settings", () => {
  it("an admin sees and can rename their site and its entity", async () => {
    const site = await withUser(conn, adminA, (q) => getSite(q, ids.siteA));
    expect(site).toMatchObject({ name: "Site A", isAdmin: true });
    expect(await withUser(conn, adminA, (q) => renameSite(q, ids.siteA, "Site A2", "Entity 2"))).toBe(true);
    const after = await withUser(conn, adminA, (q) => getSite(q, ids.siteA));
    expect(after).toMatchObject({ name: "Site A2", entityName: "Entity 2" });
  });

  it("a non-admin member sees the site but cannot rename it or list its people", async () => {
    const site = await withUser(conn, ids.counterA, (q) => getSite(q, ids.siteA));
    expect(site).toMatchObject({ isAdmin: false });
    expect(await withUser(conn, ids.counterA, (q) => renameSite(q, ids.siteA, "Nope", "Nope"))).toBe(false);
    const visible = await withUser(conn, ids.counterA, (q) => listSiteRoles(q, ids.siteA));
    expect(visible.every((r) => r.userId === ids.counterA)).toBe(true);
  });

  it("someone from another site cannot see the site at all", async () => {
    expect(await withUser(conn, ids.buyerB, (q) => getSite(q, ids.siteA))).toBeNull();
    expect(await withUser(conn, ids.buyerB, (q) => getSite(q, "not-a-uuid"))).toBeNull();
  });
});
