import { beforeEach, describe, expect, it } from "vitest";
import {
  checkRateLimit,
  clientIp,
  isSameOrigin,
  looksLikeSecretKey,
  normalizeEmail,
  readBunosAuthConfig,
  resetRateLimits,
  safeNextPath,
} from "./rules";

function fakeJwt(role: string): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part({ role })}.signature`;
}

describe("BUN OS key handling", () => {
  const url = "https://abcdefgh.supabase.co";

  it("accepts a publishable key or an old-style anon key", () => {
    expect(readBunosAuthConfig({ BUNOS_SUPABASE_URL: url, BUNOS_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_abc" })).toEqual({
      url,
      key: "sb_publishable_abc",
    });
    expect(readBunosAuthConfig({ BUNOS_SUPABASE_URL: `${url}/`, BUNOS_SUPABASE_PUBLISHABLE_KEY: fakeJwt("anon") })?.url).toBe(url);
  });

  it("refuses a secret key, so this app can never hold one", () => {
    expect(looksLikeSecretKey("sb_secret_abc")).toBe(true);
    expect(looksLikeSecretKey(fakeJwt("service_role"))).toBe(true);
    expect(looksLikeSecretKey("a.b.c")).toBe(true);
    expect(readBunosAuthConfig({ BUNOS_SUPABASE_URL: url, BUNOS_SUPABASE_PUBLISHABLE_KEY: "sb_secret_abc" })).toBeNull();
    expect(readBunosAuthConfig({ BUNOS_SUPABASE_URL: url, BUNOS_SUPABASE_PUBLISHABLE_KEY: fakeJwt("service_role") })).toBeNull();
  });

  it("is off when a value is missing or the address is not https", () => {
    expect(readBunosAuthConfig({})).toBeNull();
    expect(readBunosAuthConfig({ BUNOS_SUPABASE_URL: url })).toBeNull();
    expect(readBunosAuthConfig({ BUNOS_SUPABASE_URL: "http://x.supabase.co", BUNOS_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_a" })).toBeNull();
  });
});

describe("safeNextPath", () => {
  it("keeps paths inside this app", () => {
    expect(safeNextPath("/orders")).toBe("/orders");
    expect(safeNextPath("/counts/today?area=walk-in")).toBe("/counts/today?area=walk-in");
  });

  it("refuses anything that could leave the site", () => {
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "javascript:alert(1)",
      "evil.example",
      "/ok\nSet-Cookie: x=1",
      "",
      null,
      undefined,
      42,
      ["/a"],
    ]) {
      expect(safeNextPath(bad)).toBe("/");
    }
  });

  it("does not loop back to sign-in or land on an API address", () => {
    expect(safeNextPath("/login")).toBe("/");
    expect(safeNextPath("/login?next=/x")).toBe("/");
    expect(safeNextPath("/api/auth/logout")).toBe("/");
  });
});

describe("normalizeEmail", () => {
  it("trims and lower-cases", () => {
    expect(normalizeEmail("  Buyer@Example.COM ")).toBe("buyer@example.com");
  });
  it("rejects things that are not an email", () => {
    for (const bad of ["", "nope", "a@b", "a b@c.com", null, 5, { email: "a@b.co" }]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
});

describe("isSameOrigin", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  it("accepts a request from this site", () => {
    expect(isSameOrigin(h({ origin: "https://inv.example.com", host: "inv.example.com" }))).toBe(true);
    expect(isSameOrigin(h({ origin: "https://inv.example.com", host: "internal:8080", "x-forwarded-host": "inv.example.com" }))).toBe(true);
  });
  it("refuses another site, or a request that does not say where it came from", () => {
    expect(isSameOrigin(h({ origin: "https://evil.example", host: "inv.example.com" }))).toBe(false);
    expect(isSameOrigin(h({ host: "inv.example.com" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "null", host: "inv.example.com" }))).toBe(false);
  });
});

describe("clientIp", () => {
  it("uses the first forwarded address", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});

describe("checkRateLimit", () => {
  beforeEach(resetRateLimits);

  it("allows up to the limit, then blocks until the window passes", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) expect(checkRateLimit("k", 3, 60_000, t0 + i).ok).toBe(true);
    const blocked = checkRateLimit("k", 3, 60_000, t0 + 10);
    expect(blocked).toEqual({ ok: false, retryAfterSeconds: 60 });
    expect(checkRateLimit("k", 3, 60_000, t0 + 60_001).ok).toBe(true);
  });

  it("counts each address separately, and a blocked try does not extend the block", () => {
    const t0 = 5_000_000;
    expect(checkRateLimit("a", 1, 1000, t0).ok).toBe(true);
    expect(checkRateLimit("b", 1, 1000, t0).ok).toBe(true);
    expect(checkRateLimit("a", 1, 1000, t0 + 900).ok).toBe(false);
    expect(checkRateLimit("a", 1, 1000, t0 + 1001).ok).toBe(true);
  });
});

import { localTestUserId } from "./rules";

describe("local try-out sign-in", () => {
  const id = "00000000-0000-0000-0000-00000000a001";
  const local = "postgres://postgres:postgres@127.0.0.1:54329/postgres";
  it("works only outside production AND with a database on this machine", () => {
    expect(localTestUserId({ NODE_ENV: "development", LOCAL_TEST_USER_ID: id, DATABASE_URL: local })).toBe(id);
  });
  it("is always off in a production build, whatever is set", () => {
    expect(localTestUserId({ NODE_ENV: "production", LOCAL_TEST_USER_ID: id, DATABASE_URL: local })).toBeNull();
  });
  it("is off when the database is not on this machine", () => {
    expect(localTestUserId({ NODE_ENV: "development", LOCAL_TEST_USER_ID: id, DATABASE_URL: "postgres://u:p@postgres.railway.internal:5432/railway" })).toBeNull();
    expect(localTestUserId({ NODE_ENV: "development", LOCAL_TEST_USER_ID: id })).toBeNull();
  });
  it("is off without a valid id", () => {
    expect(localTestUserId({ NODE_ENV: "development", DATABASE_URL: local })).toBeNull();
    expect(localTestUserId({ NODE_ENV: "development", LOCAL_TEST_USER_ID: "admin", DATABASE_URL: local })).toBeNull();
  });
});

import { publicOrigin } from "./rules";

describe("this app's public address", () => {
  const req = (headers: Record<string, string>) => ({ headers: new Headers(headers), url: "http://internal:8080/api/auth/google" });
  it("uses the forwarded host and https behind the host's proxy", () => {
    expect(publicOrigin(req({ "x-forwarded-host": "app.example.com", "x-forwarded-proto": "https", host: "internal:8080" }))).toBe("https://app.example.com");
    expect(publicOrigin(req({ host: "localhost:3100" }))).toBe("http://localhost:3100");
  });
  it("refuses a host that is not a plain host name", () => {
    expect(publicOrigin(req({ host: "evil.com/path" }))).toBeNull();
    expect(publicOrigin(req({ host: "a@b.com" }))).toBeNull();
    expect(publicOrigin(req({}))).toBeNull();
  });
});
