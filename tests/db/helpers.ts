import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

// Runs the real migration files against an in-memory Postgres, so the schema and
// security rules are tested without Docker or a Supabase project.

const MIGRATIONS_DIR = path.join(process.cwd(), "supabase", "migrations");

// The few things Supabase provides that the migrations rely on.
const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated;
  grant usage on schema public to anon, authenticated;
`;

export const ids = {
  entity: "00000000-0000-0000-0000-0000000000e1",
  siteA: "00000000-0000-0000-0000-0000000000a1",
  siteB: "00000000-0000-0000-0000-0000000000b1",
  buyerA: "00000000-0000-0000-0000-00000000a001",
  counterA: "00000000-0000-0000-0000-00000000a002",
  managerA: "00000000-0000-0000-0000-00000000a003",
  buyerB: "00000000-0000-0000-0000-00000000b001",
  areaA: "00000000-0000-0000-0000-00000000a010",
  itemA: "00000000-0000-0000-0000-00000000a020",
  itemB: "00000000-0000-0000-0000-00000000b020",
  supplierA: "00000000-0000-0000-0000-00000000a030",
  supplierItemA: "00000000-0000-0000-0000-00000000a040",
} as const;

const SEED = `
  insert into entity (id, name) values ('${ids.entity}', 'Test Entity');
  insert into location (id, entity_id, name) values
    ('${ids.siteA}', '${ids.entity}', 'Site A'),
    ('${ids.siteB}', '${ids.entity}', 'Site B');
  insert into user_role (location_id, user_id, role) values
    ('${ids.siteA}', '${ids.buyerA}', 'buyer'),
    ('${ids.siteA}', '${ids.counterA}', 'counter'),
    ('${ids.siteA}', '${ids.managerA}', 'manager'),
    ('${ids.siteB}', '${ids.buyerB}', 'buyer');
  insert into storage_area (id, location_id, name) values ('${ids.areaA}', '${ids.siteA}', 'Walk-in');
  insert into item (id, location_id, name, cost_group) values
    ('${ids.itemA}', '${ids.siteA}', 'Test Buns', 'food'),
    ('${ids.itemB}', '${ids.siteB}', 'Test Cups', 'packaging');
  insert into supplier (id, location_id, name) values ('${ids.supplierA}', '${ids.siteA}', 'Test Bakery');
  insert into supplier_item (id, location_id, supplier_id, item_id, description, units_per_pack) values
    ('${ids.supplierItemA}', '${ids.siteA}', '${ids.supplierA}', '${ids.itemA}', 'Buns 12ct', 12);
`;

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

export async function createTestDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const file of migrationFiles()) {
    try {
      await db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    }
  }
  await db.exec(SEED);
  return db;
}

/** Run queries as a signed-in user (RLS applies), then switch back to the superuser. */
export async function asUser<T>(db: PGlite, userId: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

export async function asAnon<T>(db: PGlite, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role anon;`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role;`);
  }
}
