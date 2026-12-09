import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimits, SIGN_IN_FAILED_MESSAGE } from "@/lib/auth/rules";

const signInWithPassword = vi.fn();
let configured = true;

vi.mock("@/lib/auth/bunos", () => ({
  createBunosClient: async () => (configured ? { auth: { signInWithPassword } } : null),
}));

import { POST } from "@/app/api/auth/login/route";

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://inv.example.com/api/auth/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://inv.example.com",
      host: "inv.example.com",
      "x-forwarded-for": "203.0.113.7",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  resetRateLimits();
  signInWithPassword.mockReset();
  configured = true;
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("POST /api/auth/login", () => {
  it("signs in with a normalized email", async () => {
    signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    const res = await POST(request({ email: " Buyer@Example.com ", password: "pw" }));
    expect(res.status).toBe(200);
    expect(signInWithPassword).toHaveBeenCalledWith({ email: "buyer@example.com", password: "pw" });
  });

  it("shows one fixed message for every kind of failure, never the real reason", async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { message: "Email not confirmed. Authorization: Bearer sb_secret_leak", code: "email_not_confirmed" },
    });
    const wrong = await POST(request({ email: "a@b.co", password: "bad" }));
    const malformed = await POST(request({ email: "not-an-email", password: "x" }));
    const empty = await POST(request("not json"));
    for (const res of [wrong, malformed, empty]) {
      expect(res.status).toBe(401);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: SIGN_IN_FAILED_MESSAGE });
      expect(text).not.toMatch(/confirmed|Bearer|secret/);
    }
  });

  it("never writes the password to the log", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    signInWithPassword.mockResolvedValue({ data: { user: null }, error: { message: "nope" } });
    await POST(request({ email: "a@b.co", password: "hunter2-very-secret" }));
    expect(info.mock.calls.flat().join(" ")).not.toContain("hunter2-very-secret");
  });

  it("refuses a request sent from another website", async () => {
    const res = await POST(request({ email: "a@b.co", password: "pw" }, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("blocks an address after 10 tries, and the account from anywhere", async () => {
    signInWithPassword.mockResolvedValue({ data: { user: null }, error: { message: "nope" } });
    for (let i = 0; i < 10; i++) expect((await POST(request({ email: "guessed@b.co", password: "x" }))).status).toBe(401);
    const blocked = await POST(request({ email: "guessed@b.co", password: "x" }));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    // The same account from another network is blocked too; a different account from there is not.
    const elsewhere = { "x-forwarded-for": "198.51.100.9" };
    expect((await POST(request({ email: "guessed@b.co", password: "x" }, elsewhere))).status).toBe(429);
    expect((await POST(request({ email: "someone-else@b.co", password: "x" }, elsewhere))).status).toBe(401);
  });

  it("says so plainly when sign-in has not been set up", async () => {
    configured = false;
    const res = await POST(request({ email: "a@b.co", password: "pw" }));
    expect(res.status).toBe(503);
  });
});
