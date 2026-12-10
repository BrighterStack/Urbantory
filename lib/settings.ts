import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { asServer, type Queryable } from "./db";

// Connections: the keys and addresses of outside services (mail, BUN OS). They can be typed
// into the app by a group admin instead of into Railway. Rules:
//   - A value is encrypted before it is stored. The unlocking key (APP_SECRETS_KEY) lives only
//     in a Railway variable, so the database alone gives nothing away.
//   - A value is never shown again once saved: the screen shows only its last 4 characters.
//   - A value saved in the app wins over a Railway variable of the same name.

export type SettingName =
  | "RESEND_API_KEY"
  | "ORDERS_FROM_EMAIL"
  | "RESEND_WEBHOOK_SECRET"
  | "BUNOS_API_URL"
  | "BUNOS_API_KEY"
  | "TOAST_API_HOST"
  | "TOAST_CLIENT_ID"
  | "TOAST_CLIENT_SECRET";

export type SettingInfo = {
  name: SettingName;
  group: "Email (Resend)" | "BUN OS alerts" | "Toast";
  label: string;
  help: string;
  /** A secret is masked on screen; a plain value (an address) is shown in full. */
  secret: boolean;
  /** Returns a plain reason when the value is not acceptable. */
  check: (value: string) => string | null;
};

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export const SETTINGS: SettingInfo[] = [
  {
    name: "RESEND_API_KEY",
    group: "Email (Resend)",
    label: "Resend API key",
    help: "From resend.com → API Keys. Lets the app send orders and fetch invoice attachments.",
    secret: true,
    check: (v) => (/^re_[A-Za-z0-9_-]{10,200}$/.test(v) ? null : "A Resend API key starts with re_ ."),
  },
  {
    name: "ORDERS_FROM_EMAIL",
    group: "Email (Resend)",
    label: "Send orders from",
    help: "An address on a domain you verified in Resend, for example orders@yourdomain.com.",
    secret: false,
    check: (v) => (v.length <= 254 && EMAIL.test(v) ? null : "That does not look like an email address."),
  },
  {
    name: "RESEND_WEBHOOK_SECRET",
    group: "Email (Resend)",
    label: "Resend webhook signing secret",
    help: "From resend.com → Webhooks, after adding the webhook shown below. Proves an incoming invoice email really came from Resend.",
    secret: true,
    check: (v) => (/^whsec_[A-Za-z0-9+/=]{16,200}$/.test(v) ? null : "A webhook signing secret starts with whsec_ ."),
  },
  {
    name: "BUNOS_API_URL",
    group: "BUN OS alerts",
    label: "BUN OS alerts address",
    help: "The https:// address BUN OS gives for receiving alerts.",
    secret: false,
    check: (v) => {
      try {
        const u = new URL(v);
        return u.protocol === "https:" && !u.username && !u.password ? null : "The address must start with https:// and carry no password.";
      } catch {
        return "That does not look like a web address.";
      }
    },
  },
  {
    name: "BUNOS_API_KEY",
    group: "BUN OS alerts",
    label: "BUN OS alerts key",
    help: "The key BUN OS makes for this app's alerts only. Not a Supabase key.",
    secret: true,
    check: (v) =>
      v.length < 16 || v.length > 500 || /\s/.test(v)
        ? "That key looks too short or has spaces in it."
        : /service_role|^sb_secret_/i.test(v) || v.startsWith("eyJ")
          ? "That looks like a Supabase key. This app must never hold one; ask for a key made only for alerts."
          : null,
  },
  {
    name: "TOAST_API_HOST",
    group: "Toast",
    label: "Toast API address",
    help: "The https:// address Toast gave you for its API (the hostname only, nothing after it).",
    secret: false,
    check: (v) => (/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/?$/i.test(v) ? null : "Enter the address as https://name.example.com with nothing after it."),
  },
  {
    name: "TOAST_CLIENT_ID",
    group: "Toast",
    label: "Toast client ID",
    help: "From Toast: Integrations → Toast API access → your credentials. It needs the menus:read permission.",
    secret: true,
    check: (v) => (v.length >= 8 && v.length <= 200 && !/\s/.test(v) ? null : "That client ID looks too short or has spaces in it."),
  },
  {
    name: "TOAST_CLIENT_SECRET",
    group: "Toast",
    label: "Toast client secret",
    help: "Shown once by Toast next to the client ID.",
    secret: true,
    check: (v) => (v.length >= 16 && v.length <= 500 && !/\s/.test(v) ? null : "That client secret looks too short or has spaces in it."),
  },
];

const byName = new Map(SETTINGS.map((s) => [s.name, s]));
export const isSettingName = (name: string): name is SettingName => byName.has(name as SettingName);

// ---- locking and unlocking ---------------------------------------------------------------

function masterKey(): Buffer | null {
  const raw = process.env.APP_SECRETS_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

/** Can the app store connections at all? Not without its unlocking key. */
export function vaultReady(): boolean {
  return masterKey() !== null;
}

/** AES-256-GCM. The setting's name is bound in, so one sealed value cannot be swapped for another. */
export function seal(name: string, value: string, key = masterKey()): Buffer {
  if (!key) throw new Error("The app's unlocking key is not set.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(name, "utf8"));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]);
}

export function unseal(name: string, sealed: Buffer, key = masterKey()): string | null {
  if (!key || sealed.length < 30 || sealed[0] !== 1) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(1, 13));
    decipher.setAAD(Buffer.from(name, "utf8"));
    decipher.setAuthTag(sealed.subarray(13, 29));
    return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString("utf8");
  } catch {
    return null; // wrong key or a tampered value
  }
}

// ---- reading ---------------------------------------------------------------------------

type Cache = { at: number; values: Map<string, string> };
const shared = globalThis as unknown as { __urbantorySettings?: Cache };
const FRESH_MS = 30_000;

async function stored(q?: Queryable): Promise<Map<string, string>> {
  const cached = shared.__urbantorySettings;
  if (!q && cached && Date.now() - cached.at < FRESH_MS) return cached.values;
  const values = new Map<string, string>();
  if (vaultReady()) {
    const load = async (c: Queryable) => (await c.query(`select name, sealed from app_setting`)).rows as { name: string; sealed: Buffer }[];
    for (const row of q ? await load(q) : await asServer(load)) {
      const value = unseal(row.name, row.sealed);
      if (value) values.set(row.name, value);
    }
  }
  if (!q) shared.__urbantorySettings = { at: Date.now(), values };
  return values;
}

/** The value of a connection: what was saved in the app, else the Railway variable, else null. */
export async function getSetting(name: SettingName, q?: Queryable): Promise<string | null> {
  let saved: string | undefined;
  try {
    saved = (await stored(q)).get(name);
  } catch {
    saved = undefined; // the database is not reachable; fall back to the Railway variable
  }
  return saved ?? (process.env[name]?.trim() || null);
}

export type SettingStatus = SettingInfo & {
  /** Where the value in use comes from. */
  source: "app" | "railway" | "none";
  /** Last 4 characters of a secret, or the whole of a plain value. Never the secret itself. */
  shown: string | null;
  updatedAt: string | null;
};

const mask = (info: SettingInfo, value: string) => (info.secret ? `…${value.slice(-4)}` : value);

export async function listSettings(q: Queryable): Promise<SettingStatus[]> {
  const rows = (
    await q.query(`select name, hint, to_char(updated_at at time zone 'America/New_York', 'Mon FMDD, FMHH12:MI AM') as "updatedAt" from app_setting`)
  ).rows as { name: string; hint: string | null; updatedAt: string }[];
  const saved = new Map(rows.map((r) => [r.name, r]));
  return SETTINGS.map((info) => {
    const row = saved.get(info.name);
    const env = process.env[info.name]?.trim();
    if (row) return { ...info, source: "app" as const, shown: row.hint, updatedAt: row.updatedAt };
    if (env) return { ...info, source: "railway" as const, shown: mask(info, env), updatedAt: null };
    return { ...info, source: "none" as const, shown: null, updatedAt: null };
  });
}

// ---- changing (the caller has already checked the person is a group admin) -------------

export async function saveSetting(q: Queryable, userId: string, name: SettingName, raw: string): Promise<string | null> {
  const info = byName.get(name)!;
  const value = raw.trim();
  const problem = info.check(value);
  if (problem) return problem;
  if (!vaultReady()) return "The app cannot store keys yet: its unlocking key (APP_SECRETS_KEY) is not set in Railway.";
  await q.query(
    `insert into app_setting (name, sealed, hint, updated_by) values ($1, $2, $3, $4)
     on conflict (name) do update set sealed = excluded.sealed, hint = excluded.hint, updated_by = excluded.updated_by, updated_at = now()`,
    [name, seal(name, value), mask(info, value), userId],
  );
  await q.query(`insert into app_setting_log (name, action, changed_by) values ($1, 'set', $2)`, [name, userId]);
  shared.__urbantorySettings = undefined;
  return null;
}

export async function clearSetting(q: Queryable, userId: string, name: SettingName): Promise<void> {
  const res = await q.query(`delete from app_setting where name = $1 returning name`, [name]);
  if (res.rows.length > 0) await q.query(`insert into app_setting_log (name, action, changed_by) values ($1, 'cleared', $2)`, [name, userId]);
  shared.__urbantorySettings = undefined;
}

export async function isGroupAdmin(q: Queryable): Promise<boolean> {
  return ((await q.query(`select app.is_group_admin() as ok`)).rows[0] as { ok: boolean }).ok === true;
}
