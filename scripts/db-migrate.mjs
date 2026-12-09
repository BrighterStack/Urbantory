// Builds or updates the Railway Postgres database from supabase/migrations.
// Each migration file runs once, in order; which ones have run is remembered in the database.
//
//   npm run db:migrate            apply to the Railway database linked to this folder
//   npm run db:migrate -- --print just print the SQL that would run
//
// The Railway database is private (not reachable from the internet), so the SQL is sent
// through Railway's secure shell and run inside the database container.
// When we move to Supabase, its own tooling applies the same migration files and this script retires.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const migrationsDir = path.join(root, "supabase", "migrations");
const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();

for (const f of files) {
  if (!/^[\w.-]+$/.test(f)) throw new Error(`Unexpected migration file name: ${f}`);
}

const parts = [
  "\\set ON_ERROR_STOP on",
  "\\set QUIET on",
  "set client_min_messages = warning;",
  readFileSync(path.join(root, "db", "postgres-compat.sql"), "utf8"),
  `create schema if not exists migrate_meta;
   create table if not exists migrate_meta.applied (
     filename text primary key,
     applied_at timestamptz not null default now()
   );`,
];

for (const f of files) {
  parts.push(
    `select not exists (select 1 from migrate_meta.applied where filename = '${f}') as should_run \\gset`,
    "\\if :should_run",
    `\\echo Applying ${f}`,
    "begin;",
    readFileSync(path.join(migrationsDir, f), "utf8"),
    `insert into migrate_meta.applied (filename) values ('${f}');`,
    "commit;",
    "\\else",
    `\\echo Already applied: ${f}`,
    "\\endif",
  );
}
parts.push(
  `select 'Database has ' || count(*) || ' tables.' from pg_tables where schemaname = 'public';`,
);
const sql = parts.join("\n") + "\n";

if (process.argv.includes("--print")) {
  process.stdout.write(sql);
  process.exit(0);
}

const result = spawnSync(
  "railway",
  ["ssh", "-s", "Postgres", "--", "psql", "-U", "postgres", "-d", "railway", "-tA", "-f", "-"],
  { input: sql, stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" },
);
if (result.error) {
  console.error("Could not run the Railway command line tool. Is it installed and logged in?", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
