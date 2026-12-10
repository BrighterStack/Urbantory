// Local try-out: runs the app on this machine against a throwaway in-memory database,
// signed in as a test admin. Nothing here touches the live site or the live database.
//   npm run dev:local   ->  http://localhost:3100
// Data is synthetic and is gone when you stop it.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const DB_PORT = 54329;
const APP_PORT = 3100;
// The id the first-site migration makes an admin of the first site.
const TEST_USER = "119f75ed-bef6-4e84-9a70-a0bfc621081d";

const root = process.cwd();
// With a folder (npm run dev:local -- <folder>, or LOCAL_DB_DIR) the app opens a database kept in
// that folder instead of an empty one: the MarketMan dress rehearsal (trial/) leaves one behind.
const kept = process.argv[2] || process.env.LOCAL_DB_DIR || "";
if (kept && !existsSync(kept)) {
  console.error(`No database folder at ${kept}. Run the trial first.`);
  process.exit(1);
}
const db = kept ? new PGlite(kept) : new PGlite();
if (!kept) {
await db.exec(readFileSync(path.join(root, "db", "postgres-compat.sql"), "utf8"));
const dir = path.join(root, "supabase", "migrations");
for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  await db.exec(readFileSync(path.join(dir, file), "utf8"));
}
// A second, made-up location (local try-out only) so moving between locations can be tried.
await db.exec(`
  with e as (insert into entity (name) values ('Example Group Two') returning id),
       l as (insert into location (entity_id, name, timezone, brand) select id, 'Example Second Kitchen', 'America/New_York', 'bao' from e returning id)
  insert into user_role (location_id, user_id, role) select id, '${TEST_USER}', 'admin' from l;
`);
// Give the test admin every role, so every screen can be tried.
await db.exec(`
  insert into user_role (location_id, user_id, role)
  select l.id, '${TEST_USER}', r::public.app_role
  from location l, unnest(array['counter','receiver','buyer','manager']) r
  on conflict do nothing;
`);
}

const server = new PGLiteSocketServer({ db, port: DB_PORT, host: "127.0.0.1" });
await server.start();
console.log(`Throwaway database ready. Starting the app on http://localhost:${APP_PORT} ...`);

const next = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "dev", "-p", String(APP_PORT)], {
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "development",
    DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres`,
    DATABASE_POOL_MAX: "1", // the in-memory database handles one conversation at a time
    LOCAL_TEST_USER_ID: TEST_USER,
    ANTHROPIC_API_KEY: "",
    // A throwaway unlocking key, so the Connections screen can be tried. Never used anywhere real.
    APP_SECRETS_KEY: Buffer.alloc(32, 7).toString("base64"),
    RESEND_API_KEY: "",
    RESEND_WEBHOOK_SECRET: "",
    BUNOS_API_KEY: "",
  },
});
const stop = async () => {
  next.kill();
  await server.stop().catch(() => {});
  process.exit(0);
};
next.on("exit", stop);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
