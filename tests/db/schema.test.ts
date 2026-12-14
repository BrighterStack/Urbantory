import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { asAnon, asUser, createTestDb, ids } from "./helpers";

let db: PGlite;

beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

describe("security: who can see and change what", () => {
  it("has row-level security switched on for every table", async () => {
    const res = await db.query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname = 'public' and not rowsecurity`,
    );
    expect(res.rows).toEqual([]);
  });

  it("every table except entity carries a location_id", async () => {
    const res = await db.query<{ table_name: string }>(`
      select t.table_name from information_schema.tables t
      where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
        and t.table_name not in ('entity', 'location', 'app_setting', 'app_setting_log', 'job_run', 'waiting_person') -- the last four are for the whole group (a waiting person has no location yet)
        and not exists (
          select 1 from information_schema.columns c
          where c.table_schema = 'public' and c.table_name = t.table_name and c.column_name = 'location_id')`);
    expect(res.rows).toEqual([]);
  });

  it("a user only sees their own site's data", async () => {
    const rows = await asUser(db, ids.buyerA, () => db.query<{ name: string }>(`select name from item`));
    expect(rows.rows.map((r) => r.name)).toEqual(["Test Buns"]);

    const sites = await asUser(db, ids.buyerB, () => db.query<{ name: string }>(`select name from location`));
    expect(sites.rows.map((r) => r.name)).toEqual(["Site B"]);
  });

  it("someone who is not signed in sees nothing", async () => {
    await expect(asAnon(db, () => db.query(`select * from item`))).rejects.toThrow(/permission denied/);
  });

  it("a signed-in user with no role sees nothing", async () => {
    const stranger = "00000000-0000-0000-0000-00000000ffff";
    const rows = await asUser(db, stranger, () => db.query(`select * from item`));
    expect(rows.rows).toEqual([]);
  });

  it("a buyer can add items at their own site but not at another site", async () => {
    await asUser(db, ids.buyerA, () =>
      db.query(`insert into item (location_id, name, cost_group) values ($1, 'Buyer Item', 'food')`, [ids.siteA]),
    );
    await expect(
      asUser(db, ids.buyerA, () =>
        db.query(`insert into item (location_id, name, cost_group) values ($1, 'Sneaky', 'food')`, [ids.siteB]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("a counter cannot change the catalog", async () => {
    await expect(
      asUser(db, ids.counterA, () =>
        db.query(`insert into item (location_id, name, cost_group) values ($1, 'Nope', 'food')`, [ids.siteA]),
      ),
    ).rejects.toThrow(/row-level security/);

    const res = await asUser(db, ids.counterA, () =>
      db.query(`update item set name = 'Renamed' where id = $1`, [ids.itemA]),
    );
    expect(res.affectedRows).toBe(0);
  });

  it("only an admin can hand out roles", async () => {
    await expect(
      asUser(db, ids.managerA, () =>
        db.query(`insert into user_role (location_id, user_id, role) values ($1, $2, 'admin')`, [
          ids.siteA,
          ids.managerA,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("data rules", () => {
  it("a row cannot point at another site's data", async () => {
    await expect(
      db.query(
        `insert into supplier_item (location_id, supplier_id, item_id, description, units_per_pack)
         values ($1, $2, $3, 'Cross-site', 1)`,
        [ids.siteA, ids.supplierA, ids.itemB],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("an item has at most 4 count units, and the first is the base unit", async () => {
    const add = (position: number, unit: string, factor: number) =>
      db.query(`insert into item_unit (location_id, item_id, position, unit, to_base_factor) values ($1,$2,$3,$4,$5)`, [
        ids.siteA,
        ids.itemA,
        position,
        unit,
        factor,
      ]);
    await add(1, "each", 1);
    await add(2, "dozen", 12);
    await add(3, "case", 96);
    await add(4, "pallet", 960);
    await expect(add(5, "truck", 9600)).rejects.toThrow(/check constraint/);
    await expect(
      db.query(`update item_unit set to_base_factor = 2 where item_id = $1 and position = 1`, [ids.itemA]),
    ).rejects.toThrow(/item_unit_base_is_one/);
  });

  it("the same supplier cannot have two invoices with the same number", async () => {
    const add = () =>
      db.query(
        `insert into invoice (location_id, supplier_id, source, invoice_number, total) values ($1, $2, 'email', 'INV-1', 10)`,
        [ids.siteA, ids.supplierA],
      );
    await add();
    await expect(add()).rejects.toThrow(/duplicate key/);
  });

  it("price history can be added to but never rewritten", async () => {
    await asUser(db, ids.buyerA, () =>
      db.query(
        `insert into price_history (location_id, supplier_item_id, price, effective_date, source)
         values ($1, $2, 4.25, '2026-12-01', 'manual')`,
        [ids.siteA, ids.supplierItemA],
      ),
    );
    await expect(db.query(`update price_history set price = 1`)).rejects.toThrow(/cannot be changed/);
  });

  it("auto-posting above an amount needs the amount", async () => {
    await expect(
      db.query(`update location set invoice_posting = 'approve_above_amount' where id = $1`, [ids.siteA]),
    ).rejects.toThrow(/location_threshold_needed/);
  });
});

describe("counts", () => {
  let countId: string;

  it("a counter can record a count", async () => {
    countId = await asUser(db, ids.counterA, async () => {
      const res = await db.query<{ id: string }>(
        `insert into stock_count (location_id, storage_area_id, count_type, count_date, counted_by)
         values ($1, $2, 'month_end', '2026-12-31', $3) returning id`,
        [ids.siteA, ids.areaA, ids.counterA],
      );
      await db.query(
        `insert into stock_count_line (location_id, stock_count_id, item_id, storage_area_id, qty_by_unit, qty_base)
         values ($1, $2, $3, $4, '{"case": 2, "each": 7}', 199)`,
        [ids.siteA, res.rows[0].id, ids.itemA, ids.areaA],
      );
      return res.rows[0].id;
    });
    expect(countId).toBeTruthy();
  });

  it("a counter cannot lock a count; a manager can", async () => {
    await expect(
      asUser(db, ids.counterA, () => db.query(`update stock_count set status = 'locked' where id = $1`, [countId])),
    ).rejects.toThrow(/Only a manager/);

    await asUser(db, ids.managerA, () => db.query(`update stock_count set status = 'locked' where id = $1`, [countId]));
    const res = await db.query<{ locked_by: string }>(`select locked_by from stock_count where id = $1`, [countId]);
    expect(res.rows[0].locked_by).toBe(ids.managerA);
  });

  it("a locked count cannot be changed, even by a manager or the server", async () => {
    await expect(
      asUser(db, ids.managerA, () =>
        db.query(`update stock_count_line set qty_base = 1 where stock_count_id = $1`, [countId]),
      ),
    ).rejects.toThrow(/locked/);
    await expect(db.query(`update stock_count set status = 'submitted' where id = $1`, [countId])).rejects.toThrow(
      /locked/,
    );
    await expect(db.query(`delete from stock_count where id = $1`, [countId])).rejects.toThrow(/locked/);
  });
});

describe("change log", () => {
  it("records who changed what", async () => {
    await asUser(db, ids.buyerA, () => db.query(`update item set par = 40 where id = $1`, [ids.itemA]));
    const res = await db.query<{ changed_by: string; old_par: string | null; new_par: string }>(
      `select changed_by, old_row ->> 'par' as old_par, new_row ->> 'par' as new_par
       from change_log where table_name = 'item' and row_id = $1 and action = 'update'
       order by id desc limit 1`,
      [ids.itemA],
    );
    expect(res.rows[0].changed_by).toBe(ids.buyerA);
    expect(res.rows[0].old_par).toBeNull();
    expect(Number(res.rows[0].new_par)).toBe(40);
  });

  it("managers can read it, counters cannot, and nobody can edit it", async () => {
    const manager = await asUser(db, ids.managerA, () => db.query(`select 1 from change_log limit 1`));
    expect(manager.rows.length).toBe(1);
    const counter = await asUser(db, ids.counterA, () => db.query(`select 1 from change_log limit 1`));
    expect(counter.rows.length).toBe(0);
    await expect(db.query(`delete from change_log`)).rejects.toThrow(/cannot be changed/);
  });
});

describe("first site", () => {
  const firstAdmin = "119f75ed-bef6-4e84-9a70-a0bfc621081d";

  it("exists with one admin, who can rename the site and its entity", async () => {
    const roles = await asUser(db, firstAdmin, () =>
      db.query<{ site: string; role: string }>(
        `select l.name as site, ur.role::text as role from user_role ur join location l on l.id = ur.location_id`,
      ),
    );
    expect(roles.rows).toEqual([{ site: "Bun Burger Kitchen", role: "admin" }]);

    const renamed = await asUser(db, firstAdmin, async () => {
      const e = await db.query(`update entity set legal_name = 'Example Legal Name LLC' where name = 'Bun Burger Kitchen'`);
      const l = await db.query(`update location set name = 'Bun Burger Kitchen - Lakewood' where name = 'Bun Burger Kitchen'`);
      return [e.affectedRows, l.affectedRows];
    });
    expect(renamed).toEqual([1, 1]);
  });

  it("someone who is not an admin of that site cannot rename its entity", async () => {
    const res = await asUser(db, ids.managerA, () => db.query(`update entity set name = 'Hacked'`));
    expect(res.affectedRows).toBe(0);
  });
});
