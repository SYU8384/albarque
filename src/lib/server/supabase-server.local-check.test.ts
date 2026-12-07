import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), getSession: vi.fn() }));

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: mocks.getUser, getSession: mocks.getSession } }) }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getUser: mocks.getUser } }) }));

import { requireAuthenticatedUser } from "./supabase-server";

const secret = "test-secret-at-least-32-characters-long";
const base = "https://supabase.example.com";
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(overrides: Record<string, unknown> = {}, key = secret) {
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
    sub: "user-1", exp: Math.floor(Date.now() / 1000) + 3600, iss: `${base}/auth/v1`, aud: "authenticated", role: "authenticated", email: "a@example.com", ...overrides,
  })}`;
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}
const remoteUser = { id: "user-1", email: "remote@example.com" };

describe("requireAuthenticatedUser local check", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", base);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("SUPABASE_JWT_SECRET", secret);
    mocks.getUser.mockReset().mockResolvedValue({ data: { user: remoteUser }, error: null });
    mocks.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: token() } } });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("makes no auth service call for a read with a valid cookie token", async () => {
    const user = await requireAuthenticatedUser(undefined, { localCheck: true });
    expect(user).toMatchObject({ id: "user-1", email: "a@example.com" });
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("accepts a bearer token locally", async () => {
    const request = new Request("http://localhost/api", { headers: { authorization: `Bearer ${token()}` } });
    await expect(requireAuthenticatedUser(request, { localCheck: true })).resolves.toMatchObject({ id: "user-1" });
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("asks the auth service when the local check is not requested", async () => {
    await expect(requireAuthenticatedUser()).resolves.toBe(remoteUser);
    expect(mocks.getUser).toHaveBeenCalledOnce();
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("falls back to the auth service when no secret is configured", async () => {
    vi.stubEnv("SUPABASE_JWT_SECRET", "");
    await expect(requireAuthenticatedUser(undefined, { localCheck: true })).resolves.toBe(remoteUser);
    expect(mocks.getUser).toHaveBeenCalledOnce();
  });

  it.each([
    ["an expired token", () => token({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ["a token signed with another secret", () => token({}, "another-secret-at-least-32-characters")],
    ["a token for another audience", () => token({ aud: "anon" })],
  ])("falls back to the auth service for %s", async (_name, make) => {
    mocks.getSession.mockResolvedValue({ data: { session: { access_token: make() } } });
    await expect(requireAuthenticatedUser(undefined, { localCheck: true })).resolves.toBe(remoteUser);
    expect(mocks.getUser).toHaveBeenCalledOnce();
  });

  it("lets the auth service refuse when there is no session", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: null } });
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { message: "no session" } });
    await expect(requireAuthenticatedUser(undefined, { localCheck: true })).rejects.toMatchObject({ name: "AuthRequiredError" });
  });

  it("falls back when reading the session throws", async () => {
    mocks.getSession.mockRejectedValue(new Error("cookies unavailable"));
    await expect(requireAuthenticatedUser(undefined, { localCheck: true })).resolves.toBe(remoteUser);
  });
});
