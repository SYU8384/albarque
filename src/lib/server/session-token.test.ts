import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { userFromClaims, verifySessionToken } from "./session-token";

const secret = "test-secret-at-least-32-characters-long";
const issuer = "https://supabase.example.com/auth/v1";
const now = 1_800_000_000;
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function sign(claims: Record<string, unknown>, { key = secret, header = { alg: "HS256", typ: "JWT" } }: { key?: string; header?: Record<string, unknown> } = {}) {
  const body = `${b64(header)}.${b64(claims)}`;
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}
const good = { sub: "user-1", exp: now + 3600, iss: issuer, aud: "authenticated", role: "authenticated", email: "a@example.com" };
const verify = (token: string, at = now) => verifySessionToken(token, { secret, issuer, now: at });

describe("verifySessionToken", () => {
  it("accepts a valid token and returns its claims", () => {
    expect(verify(sign(good))).toMatchObject({ sub: "user-1", email: "a@example.com" });
  });

  it("rejects a token signed with another secret or with a changed body", () => {
    expect(verify(sign(good, { key: "another-secret-at-least-32-characters" }))).toBeNull();
    const [head, , signature] = sign(good).split(".");
    expect(verify(`${head}.${b64({ ...good, sub: "user-2" })}.${signature}`)).toBeNull();
  });

  it("rejects other algorithms, including none", () => {
    expect(verify(sign(good, { header: { alg: "none", typ: "JWT" } }))).toBeNull();
    expect(verify(`${b64({ alg: "none" })}.${b64(good)}.`)).toBeNull();
    expect(verify(sign(good, { header: { alg: "HS512", typ: "JWT" } }))).toBeNull();
  });

  it("rejects an expired token, allowing only a few seconds of clock difference", () => {
    expect(verify(sign({ ...good, exp: now - 60 }))).toBeNull();
    expect(verify(sign({ ...good, exp: now - 2 }))).not.toBeNull();
    expect(verify(sign({ ...good, exp: now }), now + 5)).toBeNull();
  });

  it("rejects a token that is not yet valid", () => {
    expect(verify(sign({ ...good, nbf: now + 600 }))).toBeNull();
  });

  it("rejects the wrong issuer, audience or role and a missing subject or expiry", () => {
    expect(verify(sign({ ...good, iss: "https://other.example.com/auth/v1" }))).toBeNull();
    expect(verify(sign({ ...good, aud: "anon" }))).toBeNull();
    expect(verify(sign({ ...good, role: "service_role" }))).toBeNull();
    expect(verify(sign({ ...good, sub: "" }))).toBeNull();
    const noExpiry: Record<string, unknown> = { ...good };
    delete noExpiry.exp;
    expect(verify(sign(noExpiry))).toBeNull();
  });

  it("rejects malformed input and an empty secret", () => {
    for (const token of ["", "a.b", "a.b.c.d", "..", "not a token"]) expect(verify(token)).toBeNull();
    expect(verifySessionToken(sign(good), { secret: "", issuer, now })).toBeNull();
  });
});

describe("userFromClaims", () => {
  it("builds the user fields a route reads from the token", () => {
    expect(userFromClaims({ sub: "user-1", exp: 1, email: "a@example.com", app_metadata: { role: "admin" } })).toMatchObject({
      id: "user-1", email: "a@example.com", aud: "authenticated", app_metadata: { role: "admin" }, user_metadata: {}, is_anonymous: false,
    });
  });
});
