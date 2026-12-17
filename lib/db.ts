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

export type RoleAtLocation = { locationId: string; locationName: string; role: string; isDemo: boolean };

/** The roles this person holds, by site. No rows means no access. */
export async function listRoles(q: Queryable): Promise<RoleAtLocation[]> {
  const res = await q.query(
    `select ur.location_id as "locationId", l.name as "locationName", ur.role::text as role, l.is_demo as "isDemo"
     from user_role ur
     join location l on l.id = ur.location_id
     where ur.user_id = (select auth.uid()) and l.active
     order by l.name, ur.role`,
  );
  return res.rows as RoleAtLocation[];
}

// ---------------------------------------------------------------------------
// Roles by email
// ---------------------------------------------------------------------------

/**
 * Turn pending grants (made by email) into live roles for the person who just proved they own
 * that email. MUST run with the server's own database access, never as the person, and only with
 * an email that BUN OS has confirmed: otherwise anyone could register someone else's address
 * and pick up their role.
 */
export async function claimRoles(
  conn: Queryable,
  user: { id: string; email: string | null; emailConfirmed: boolean },
): Promise<void> {
  if (!user.email || !user.emailConfirmed || !UUID.test(user.id)) return;
  await conn.query("begin");
  try {
    await conn.query(
      `update user_role p set user_id = $1
       where p.user_id is null and p.email = $2
         and not exists (
           select 1 from user_role x
           where x.user_id = $1 and x.location_id = p.location_id and x.role = p.role)`,
      [user.id, user.email],
    );
    // Anything still pending for this email duplicates a role the person already holds.
    await conn.query("delete from user_role where user_id is null and email = $1", [user.email]);
    // Keep the email on file so admins see a name, not an id.
    await conn.query("update user_role set email = $2 where user_id = $1 and email is distinct from $2", [
      user.id,
      user.email,
    ]);
    await conn.query("commit");
  } catch (err) {
    await conn.query("rollback");
    throw err;
  }
}

/**
 * Settle what this person can open, whichever screen they arrive on: pick up roles given to their
 * email, and if they still have none at a real location, put them on the list admins see. Returns
 * whether they can open any real location. MUST run with the server's own database access.
 */
export async function settleAccess(conn: Queryable, user: { id: string; email: string | null; emailConfirmed: boolean }): Promise<boolean> {
  await claimRoles(conn, user);
  const res = await conn.query(
    `select 1 from user_role ur join location l on l.id = ur.location_id where ur.user_id = $1 and l.active and not l.is_demo limit 1`,
    [user.id],
  );
  if (res.rows.length > 0) return true;
  await noteWaitingPerson(conn, user);
  return false;
}

export const ROLES = ["counter", "receiver", "buyer", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];

export type SiteInfo = {
  locationId: string;
  name: string;
  entityId: string;
  entityName: string;
  isAdmin: boolean;
  /** The signed-in person's own roles at this site. */
  roles: Role[];
  /** Every location this person can open, for the location switcher. */
  sites: { id: string; name: string }[];
  /** Which restaurant brand's colors this location wears. */
  brand: "bun" | "bao";
  /** A demo location: made-up data, kept apart from the real ones. */
  isDemo: boolean;
  /** Open alerts at this site, for the bell. */
  openAlerts: number;
};

/** True if the person holds any of these roles at the site. For showing or hiding screens; the database decides for real. */
export function can(site: SiteInfo, ...roles: Role[]): boolean {
  return site.roles.some((r) => roles.includes(r));
}

/** A site the person belongs to, or null (not a member, or no such site: the rules hide it either way). */
export async function getSite(q: Queryable, locationId: string): Promise<SiteInfo | null> {
  if (!UUID.test(locationId)) return null;
  const res = await q.query(
    `select l.id as "locationId", l.name, l.brand, l.is_demo as "isDemo", e.id as "entityId", e.name as "entityName",
            app.has_role(l.id, '{admin}'::public.app_role[]) as "isAdmin",
            coalesce((select array_agg(ur.role::text) from user_role ur
                      where ur.location_id = l.id and ur.user_id = (select auth.uid())), '{}') as roles,
            coalesce((select json_agg(json_build_object('id', x.id, 'name', x.name) order by x.name) from location x
                      where x.active and x.is_demo = l.is_demo and exists (select 1 from user_role r where r.location_id = x.id and r.user_id = (select auth.uid()))), '[]'::json) as sites,
            (select count(*)::int from alert a where a.location_id = l.id and a.resolved_at is null) as "openAlerts"
     from location l join entity e on e.id = l.entity_id
     where l.id = $1 and l.active`,
    [locationId],
  );
  return (res.rows[0] as SiteInfo | undefined) ?? null;
}

export type SiteRole = { id: string; email: string | null; userId: string | null; role: Role; pending: boolean };

export async function listSiteRoles(q: Queryable, locationId: string): Promise<SiteRole[]> {
  const res = await q.query(
    `select id, email, user_id as "userId", role::text as role, (user_id is null) as pending
     from user_role ur where ur.location_id = $1
       -- A demo location is shared by people from every location: each person sees only their own roles there.
       and (ur.user_id = (select auth.uid()) or not exists (select 1 from location l where l.id = ur.location_id and l.is_demo))
     order by coalesce(email, user_id::text), role`,
    [locationId],
  );
  return res.rows as SiteRole[];
}

/** Give a role by email. If we already know whose email it is, the role is live at once; otherwise it waits. */
export async function grantRole(q: Queryable, locationId: string, email: string, role: Role): Promise<void> {
  await q.query(
    `insert into user_role (location_id, user_id, email, role, granted_by)
     select $1::uuid,
            (select ur.user_id from user_role ur where ur.email = $2 and ur.user_id is not null limit 1),
            $2, $3::public.app_role, (select auth.uid())
     where not exists (
       select 1 from user_role x
       where x.location_id = $1::uuid and x.email = $2 and x.role = $3::public.app_role)`,
    [locationId, email, role],
  );
}

export type WaitingPerson = { userId: string; email: string; firstSeen: string; lastSeen: string };

/**
 * Note that this signed-in person has no access yet, so admins can add them from a list. MUST run
 * with the server's own database access, and only records an email BUN OS has confirmed, so the
 * list never shows an address someone merely typed.
 */
export async function noteWaitingPerson(conn: Queryable, user: { id: string; email: string | null; emailConfirmed: boolean }): Promise<void> {
  if (!user.email || !user.emailConfirmed || !UUID.test(user.id) || user.email.length > 254) return;
  await conn.query(
    `insert into waiting_person (user_id, email) values ($1, $2)
     on conflict (user_id) do update set email = excluded.email, last_seen = now()`,
    [user.id, user.email],
  );
}

/** People who signed in and have no role anywhere yet. Empty unless the caller is an admin of this real location. */
export async function listWaitingPeople(q: Queryable, locationId: string): Promise<WaitingPerson[]> {
  const res = await q.query(
    `select user_id as "userId", email, first_seen::text as "firstSeen", last_seen::text as "lastSeen" from app.list_waiting_people($1)`,
    [locationId],
  );
  return res.rows as WaitingPerson[];
}

/** Give a waiting person a role here, live at once. False when they are no longer on the list. */
export async function addWaitingPerson(q: Queryable, locationId: string, userId: string, role: Role): Promise<boolean> {
  const res = await q.query("select app.add_waiting_person($1, $2, $3::public.app_role) as ok", [locationId, userId, role]);
  return (res.rows[0] as { ok?: boolean } | undefined)?.ok === true;
}

/** Hide someone from the waiting list. */
export async function dismissWaitingPerson(q: Queryable, locationId: string, userId: string): Promise<boolean> {
  const res = await q.query("select app.dismiss_waiting_person($1, $2) as ok", [locationId, userId]);
  return (res.rows[0] as { ok?: boolean } | undefined)?.ok === true;
}

/** Returns false when nothing was removed (no such row, or not allowed). */
export async function revokeRole(q: Queryable, locationId: string, roleRowId: string): Promise<boolean> {
  const res = await q.query("delete from user_role where id = $1 and location_id = $2 returning id", [
    roleRowId,
    locationId,
  ]);
  return res.rows.length > 0;
}

/** Returns false when nothing changed (not an admin of this site). */
export async function renameSite(
  q: Queryable,
  locationId: string,
  siteName: string,
  entityName?: string,
): Promise<boolean> {
  const site = await q.query("update location set name = $2 where id = $1 returning entity_id", [locationId, siteName]);
  if (site.rows.length === 0) return false;
  const entityId = (site.rows[0] as { entity_id: string }).entity_id;
  if (entityName !== undefined) await q.query("update entity set name = $2 where id = $1", [entityId, entityName]);
  return true;
}

export type AdminCompany = { id: string; name: string; locations: { id: string; name: string }[] };

/** The companies and real locations this person is an admin of: what the group settings page works on. */
export async function listAdminCompanies(q: Queryable): Promise<AdminCompany[]> {
  const res = await q.query(
    `select e.id, e.name, json_agg(json_build_object('id', l.id, 'name', l.name) order by l.name) as locations
     from location l join entity e on e.id = l.entity_id
     where l.active and not l.is_demo and app.has_role(l.id, '{admin}'::public.app_role[])
     group by e.id, e.name order by e.name`,
  );
  return res.rows as AdminCompany[];
}

/** Rename a company. False when nothing changed (no such company, or not an admin of one of its locations). */
export async function renameEntity(q: Queryable, entityId: string, name: string): Promise<boolean> {
  if (!UUID.test(entityId)) return false;
  const res = await q.query("update entity set name = $2 where id = $1 returning id", [entityId, name]);
  return res.rows.length > 0;
}

export const ORDER_APPROVAL = ["none", "manager"] as const;
export const INVOICE_POSTING = ["auto_post_clean", "approve_all", "approve_above_amount"] as const;
export type SiteSettings = {
  orderApproval: (typeof ORDER_APPROVAL)[number];
  invoicePosting: (typeof INVOICE_POSTING)[number];
  /** Invoices above this total need a manager (only with "approve_above_amount"). */
  invoiceApprovalThreshold: number | null;
  /** Flag a price that moves more than this %. Empty means the default (10%). */
  priceJumpPct: number | null;
  /** What a dish should keep after its plate cost, as % of the menu price. Empty means no target. Left out when saving means leave as is. */
  targetMarginPct?: number | null;
  /** Day of the weekly full count: 0 = Sunday ... 6 = Saturday. Empty means none. */
  weeklyCountDay: number | null;
  /** Which brand's colors the location wears. */
  brand: "bun" | "bao";
  /** Days a received delivery may wait for its invoice before a reminder. */
  invoiceReminderDays: number;
  /** The address suppliers email invoices to for this site. Empty means none. */
  invoiceInboxEmail: string | null;
  /** Toast's id for this restaurant, so its menu and prices can be pulled. Left out when saving means leave as is. */
  toastRestaurantGuid?: string | null;
  /** The units items can be counted in here (already tidied). Left out when saving means leave as is. */
  countUnits?: string[];
};

export async function getSiteSettings(q: Queryable, locationId: string): Promise<SiteSettings | null> {
  const res = await q.query(
    `select order_approval::text as "orderApproval", invoice_posting::text as "invoicePosting",
            invoice_approval_threshold::float8 as "invoiceApprovalThreshold", price_jump_pct::float8 as "priceJumpPct", target_margin_pct::float8 as "targetMarginPct",
            weekly_count_dow::int as "weeklyCountDay", brand, count_units as "countUnits",
            invoice_reminder_days::int as "invoiceReminderDays", invoice_inbox_email as "invoiceInboxEmail", toast_restaurant_guid as "toastRestaurantGuid"
     from location where id = $1`,
    [locationId],
  );
  return (res.rows[0] as SiteSettings | undefined) ?? null;
}

/** The database only lets an admin of the site change these. Returns false when it refused. */
export async function saveSiteSettings(q: Queryable, locationId: string, s: SiteSettings): Promise<boolean> {
  const res = await q.query(
    `update location set order_approval = $2::public.order_approval_mode, invoice_posting = $3::public.invoice_posting_mode,
            invoice_approval_threshold = $4, price_jump_pct = $5, weekly_count_dow = $6, brand = $7, count_units = coalesce($8::text[], count_units),
            invoice_reminder_days = $9, invoice_inbox_email = $10,
            toast_restaurant_guid = case when $11::boolean then $12::uuid else toast_restaurant_guid end,
            target_margin_pct = case when $13::boolean then $14::numeric else target_margin_pct end where id = $1 returning id`,
    [locationId, s.orderApproval, s.invoicePosting, s.invoicePosting === "approve_above_amount" ? s.invoiceApprovalThreshold : null, s.priceJumpPct, s.weeklyCountDay, s.brand === "bao" ? "bao" : "bun", s.countUnits ?? null, s.invoiceReminderDays, s.invoiceInboxEmail?.trim().toLowerCase() || null, s.toastRestaurantGuid !== undefined, s.toastRestaurantGuid || null, s.targetMarginPct !== undefined, s.targetMarginPct ?? null],
  );
  return res.rows.length > 0;
}

export type ChangeRow = {
  id: string;
  table: string;
  action: "insert" | "update" | "delete";
  changedBy: string | null;
  changedAt: string;
  oldRow: Record<string, unknown> | null;
  newRow: Record<string, unknown> | null;
};

/** The most recent changes at a site, newest first. The database shows these to managers and admins only. */
export async function listChanges(q: Queryable, locationId: string, table?: string | null): Promise<ChangeRow[]> {
  const res = await q.query(
    `select c.id::text as id, c.table_name as "table", c.action, c.changed_by as "changedBy",
            to_char(c.changed_at at time zone l.timezone, 'Mon FMDD, FMHH12:MI AM') as "changedAt", c.old_row as "oldRow", c.new_row as "newRow"
     from change_log c join location l on l.id = c.location_id
     where c.location_id = $1 and ($2::text is null or c.table_name = $2)
     order by c.changed_at desc, c.id desc limit 200`,
    [locationId, table || null],
  );
  return res.rows as ChangeRow[];
}

/** Run a trusted server-side job with the server's own database access (security rules off). Use sparingly. */
export async function asServer<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

// One pool for the whole server, however many times this file is loaded (pages and API routes can load it separately).
const shared = globalThis as unknown as { __inventoryPool?: Pool };

function getPool(): Pool {
  if (shared.__inventoryPool) return shared.__inventoryPool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const host = new URL(connectionString).hostname;
  const internal = host === "localhost" || host === "127.0.0.1" || host.endsWith(".railway.internal");
  const pool = new Pool({ connectionString, max: Number(process.env.DATABASE_POOL_MAX) || 5, ssl: internal ? false : { rejectUnauthorized: false } });
  shared.__inventoryPool = pool;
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
