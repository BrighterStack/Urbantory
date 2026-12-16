import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mintSupportToken } from "./support-token";

const user = { id: "u1", email: "person@example.test", emailConfirmed: true, name: "Example Person" };
const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());

describe("support chat token", () => {
  it("is signed, lasts an hour and says only who the person is", () => {
    const [head, body, sig] = mintSupportToken(user, "test-secret", 1_700_000_000_500)!.split(".");
    expect(read(head)).toEqual({ alg: "HS256", typ: "JWT" });
    expect(read(body)).toEqual({ sub: "u1", name: "Example Person", email: "person@example.test", iat: 1_700_000_000, exp: 1_700_003_600 });
    expect(sig).toBe(createHmac("sha256", "test-secret").update(`${head}.${body}`).digest("base64url"));
  });

  it("falls back to the email when there is no name", () => {
    expect(read(mintSupportToken({ ...user, name: " " }, "test-secret")!.split(".")[1]).name).toBe("person@example.test");
  });

  it("is not made without a secret, an email, or proof the email is theirs", () => {
    expect(mintSupportToken(user, "")).toBeNull();
    expect(mintSupportToken({ ...user, email: null }, "test-secret")).toBeNull();
    expect(mintSupportToken({ ...user, emailConfirmed: false }, "test-secret")).toBeNull();
  });
});
