import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { addWaitingPerson, dismissWaitingPerson, grantRole, listAdminCompanies, listRoles, listWaitingPeople, noteWaitingPerson, renameEntity, withUser, type Queryable } from "@/lib/db";
import { createTestDb, ids } from "./helpers";

let db: PGlite;
let conn: Queryable;

const adminA = "00000000-0000-0000-0000-00000000a009";
const counterA = "00000000-0000-0000-0000-00000000a00c";
const newcomer = "00000000-0000-0000-0000-00000000b111";
const stranger = "00000000-0000-0000-0000-00000000b222";
const unproven = "00000000-0000-0000-0000-00000000b333";
const invited = "00000000-0000-0000-0000-00000000b444";

beforeAll(async () => {
  db = await createTestDb();
  conn = { query: (text, params) => db.query(text, params as never[]) };
  await db.query(`insert into user_role (location_id, user_id, email, role) values ($1, $2, 'admin@site-a.test', 'admin'), ($1, $3, 'counter@site-a.test', 'counter')`, [
    ids.siteA,
    adminA,
    counterA,
  ]);
  await noteWaitingPerson(conn, { id: newcomer, email: "newcomer@example.com", emailConfirmed: true });
  await noteWaitingPerson(conn, { id: stranger, email: "stranger@example.com", emailConfirmed: true });
  await noteWaitingPerson(conn, { id: unproven, email: "boss@example.com", emailConfirmed: false });
}, 60_000);

const emails = async (as: string) => (await withUser(conn, as, (q) => listWaitingPeople(q, ids.siteA))).map((w) => w.email).sort();

describe("people who signed in and are waiting for access", () => {
  it("an admin sees them; an email that was never confirmed is not recorded", async () => {
    expect(await emails(adminA)).toEqual(["newcomer@example.com", "stranger@example.com"]);
  });

  it("nobody else can see the list, read the table, or add from it", async () => {
    expect(await emails(counterA)).toEqual([]);
    expect(await emails(newcomer)).toEqual([]);
    await expect(withUser(conn, counterA, (q) => q.query("select * from waiting_person"))).rejects.toThrow();
    await expect(withUser(conn, counterA, (q) => addWaitingPerson(q, ids.siteA, newcomer, "admin"))).rejects.toThrow(/Only an admin/);
    await expect(withUser(conn, newcomer, (q) => addWaitingPerson(q, ids.siteA, newcomer, "admin"))).rejects.toThrow(/Only an admin/);
    await expect(withUser(conn, adminA, (q) => addWaitingPerson(q, ids.siteB, newcomer, "counter"))).rejects.toThrow(/Only an admin/);
    expect(await withUser(conn, newcomer, listRoles)).toEqual([]);
  });

  it("adding gives the role at once and takes them off the list", async () => {
    expect(await withUser(conn, adminA, (q) => addWaitingPerson(q, ids.siteA, newcomer, "receiver"))).toBe(true);
    expect(await withUser(conn, newcomer, listRoles)).toEqual([{ locationId: ids.siteA, locationName: "Site A", role: "receiver", isDemo: false }]);
    expect(await emails(adminA)).toEqual(["stranger@example.com"]);
  });

  it("hiding removes a stranger, and a hidden person cannot be added from the list", async () => {
    expect(await withUser(conn, adminA, (q) => dismissWaitingPerson(q, ids.siteA, stranger))).toBe(true);
    expect(await emails(adminA)).toEqual([]);
    expect(await withUser(conn, adminA, (q) => addWaitingPerson(q, ids.siteA, stranger, "counter"))).toBe(false);
    expect(await withUser(conn, stranger, listRoles)).toEqual([]);
  });

  it("someone already invited by email is not listed as waiting", async () => {
    await withUser(conn, adminA, (q) => grantRole(q, ids.siteA, "invited@example.com", "buyer"));
    await noteWaitingPerson(conn, { id: invited, email: "invited@example.com", emailConfirmed: true });
    expect(await emails(adminA)).toEqual([]);
  });
});

describe("company settings", () => {
  it("an admin sees their company and the locations they run, and can rename the company", async () => {
    const companies = await withUser(conn, adminA, listAdminCompanies);
    expect(companies).toHaveLength(1);
    expect(companies[0].locations.map((l) => l.id)).toEqual([ids.siteA]);
    expect(await withUser(conn, adminA, (q) => renameEntity(q, ids.entity, "Renamed Group"))).toBe(true);
    expect((await withUser(conn, adminA, listAdminCompanies))[0].name).toBe("Renamed Group");
  });

  it("someone who is not an admin sees no company settings and cannot rename", async () => {
    expect(await withUser(conn, counterA, listAdminCompanies)).toEqual([]);
    expect(await withUser(conn, counterA, (q) => renameEntity(q, ids.entity, "Nope"))).toBe(false);
    expect(await withUser(conn, newcomer, (q) => renameEntity(q, ids.entity, "Nope"))).toBe(false);
  });
});
