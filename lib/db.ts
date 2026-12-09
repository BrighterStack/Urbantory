import { Pool } from "pg";

// Database access for the app server.
//
// Every query made on behalf of a person goes through withUser(), which switches to the
// restricted "authenticated" database role and tells the database who is asking. The security
// rules in supabase/migrations then apply, so even a bug in the app cannot read another site's data.

/** The small part of a database connection that withUser needs (pg and the test database both fit). */
export type Queryable = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Run queries as one signed-in person, inside a transaction, with the security rules on. */
export async function withUser<T>(conn: Queryable, userId: string, fn: (q: Queryable) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new Error("Invalid user id");
  await conn.query("begin");
  try {
    await conn.query("set local role authenticated");
    await conn.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    const result = await fn(conn);
    await conn.query("commit");
    return result;
  } catch (err) {
    await conn.query("rollback");
    throw err;
  }
}

export type RoleAtLocation = { locationId: string; locationName: string; role: string };

/** The roles this person holds, by site. No rows means no access. */
export async function listRoles(q: Queryable): Promise<RoleAtLocation[]> {
  const res = await q.query(
    `select ur.location_id as "locationId", l.name as "locationName", ur.role::text as role
     from user_role ur
     join location l on l.id = ur.location_id
     where ur.user_id = (select auth.uid()) and l.active
     order by l.name, ur.role`,
  );
  return res.rows as RoleAtLocation[];
}

let pool: Pool | null = null;

function getPool(): Pool {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const host = new URL(connectionString).hostname;
  const internal = host === "localhost" || host === "127.0.0.1" || host.endsWith(".railway.internal");
  pool = new Pool({ connectionString, max: 5, ssl: internal ? false : { rejectUnauthorized: false } });
  return pool;
}

/** Run queries as a signed-in person against the real database. */
export async function asUser<T>(userId: string, fn: (q: Queryable) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    return await withUser(client, userId, fn);
  } finally {
    client.release();
  }
}
