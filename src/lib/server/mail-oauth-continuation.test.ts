import { beforeEach, afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), save: vi.fn(), require: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("./mail-accounts", () => ({ requireMailAccounts: mocks.require, saveMailAccount: mocks.save }));
import { encryptSecret, decryptSecret } from "./secret-crypto";
import { createMailOAuthContinuation, mailOAuthContinuationPending, finishMailOAuthContinuation, cancelMailOAuthContinuation } from "./mail-oauth-continuation";
const token = "a".repeat(43);
function query(result: unknown = { error: null }) {
  const q = {
    eq: vi.fn(), gt: vi.fn(), lt: vi.fn(), is: vi.fn(), select: vi.fn(), delete: vi.fn(), update: vi.fn(),
    insert: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  for (const key of ["eq", "gt", "lt", "is", "select", "delete", "update"] as const) q[key].mockReturnValue(q);
  return q;
}
function payload(override: Record<string, unknown> = {}) {
  return encryptSecret(JSON.stringify({ userId: "owner", subject: "subject", accountId: "existing-account", expiresAt: Date.now() + 600000,
    credentials: { accessToken: "PRIVATE-ACCESS", refreshToken: "PRIVATE-REFRESH", subject: "subject" }, ...override }));
}
beforeEach(() => {
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef");
  mocks.from.mockReturnValue(query({ data: [{ id: "hash" }], error: null }));
  mocks.rpc.mockResolvedValue({ data: [{ encrypted_payload: payload() }], error: null });
  mocks.save.mockResolvedValue("existing-account");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); });
it("stores encrypted credentials on the server and returns only an opaque cookie token", async () => {
  const q = query(); mocks.from.mockReturnValue(q);
  const token = await createMailOAuthContinuation({ userId: "owner", subject: "subject", credentials: { accessToken: "PRIVATE-ACCESS", refreshToken: "PRIVATE-REFRESH", subject: "subject" } });
  const row = q.insert.mock.calls[0][0];
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(row.id).toMatch(/^[0-9a-f]{64}$/);
  expect(row.id).not.toBe(token);
  expect(JSON.stringify(row)).not.toContain("PRIVATE");
  expect(JSON.parse(decryptSecret(row.encrypted_payload))).toMatchObject({ userId: "owner", subject: "subject" });
  expect(Date.parse(row.expires_at) - Date.now()).toBeLessThanOrEqual(600000);
});
it("returns credential-free pending status scoped to owner, token hash and expiry", async () => {
  const q = query({ data: { id: "hash" }, error: null }); mocks.from.mockReturnValue(q);
  expect(await mailOAuthContinuationPending("owner", token)).toBe(true);
  expect(q.select).toHaveBeenCalledWith("id");
  expect(q.eq).toHaveBeenCalledWith("user_id", "owner");
  expect(q.lt).toHaveBeenCalledWith("attempts", 5);
  expect(await mailOAuthContinuationPending("owner", "bad-token")).toBe(false);
});
it("finishes the same sign-in and reconnect binding without another token exchange", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: "subject" })); vi.stubGlobal("fetch", fetch);
  expect(await finishMailOAuthContinuation("owner", token, "mailbox@outlook.com")).toBe("existing-account");
  expect(fetch).toHaveBeenCalledExactlyOnceWith("https://graph.microsoft.com/v1.0/users/mailbox%40outlook.com?$select=id", expect.objectContaining({ headers: { authorization: "Bearer PRIVATE-ACCESS" } }));
  expect(mocks.save).toHaveBeenCalledWith("owner", "outlook", "mailbox@outlook.com", expect.objectContaining({ subject: "subject", refreshToken: "PRIVATE-REFRESH" }), "existing-account", undefined);
  expect(mocks.rpc).toHaveBeenCalledWith("om_claim_email_oauth_continuation", expect.objectContaining({ p_user_id: "owner", p_lease_id: expect.any(String) }));
});
it.each([{ id: "other" }, {}, { id: null }])("never saves an unverified or different mailbox: %j", async body => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
  await expect(finishMailOAuthContinuation("owner", token, "mailbox@outlook.com")).rejects.toMatchObject({ code: "verification_failed" });
  expect(mocks.save).not.toHaveBeenCalled();
});
it.each(["http", "network", "json"])("fails safely on address verification %s", async failure => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  if (failure === "network") fetch.mockRejectedValue(new Error("PRIVATE"));
  else fetch.mockResolvedValue(failure === "json" ? new Response("PRIVATE") : Response.json({ error: "PRIVATE" }, { status: 403 }));
  await expect(finishMailOAuthContinuation("owner", token, "mailbox@outlook.com")).rejects.toMatchObject({ code: "verification_failed" });
  expect(mocks.save).not.toHaveBeenCalled();
});
it.each([{ userId: "another-owner" }, { expiresAt: 1 }, { expiresAt: null }])("rejects mismatched or expired encrypted sessions: %j", async override => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  mocks.rpc.mockResolvedValue({ data: [{ encrypted_payload: payload(override) }], error: null });
  await expect(finishMailOAuthContinuation("owner", token, "mailbox@outlook.com")).rejects.toMatchObject({ code: "expired" });
  expect(fetch).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
});
it("rejects replayed, concurrent, exhausted or foreign claims before contacting Microsoft", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); mocks.rpc.mockResolvedValue({ data: [], error: null });
  await expect(finishMailOAuthContinuation("owner", token, "mailbox@outlook.com")).rejects.toMatchObject({ code: "expired" });
  expect(fetch).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
});
it("rejects invalid addresses before consuming an attempt", async () => {
  await expect(finishMailOAuthContinuation("owner", token, "not-email")).rejects.toMatchObject({ code: "invalid_address" });
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it("cancels only the owned, unclaimed temporary session", async () => {
  const q = query(); mocks.from.mockReturnValue(q);
  await cancelMailOAuthContinuation("owner", token);
  expect(q.delete).toHaveBeenCalled(); expect(q.eq).toHaveBeenCalledWith("user_id", "owner"); expect(q.is).toHaveBeenCalledWith("lease_id", null);
  expect(mocks.save).not.toHaveBeenCalled();
});
it("does not save if another request consumed or reclaimed the verification lease", async () => {
  mocks.from.mockReturnValue(query({ data: [], error: null }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "subject" })));
  await expect(finishMailOAuthContinuation("owner", token, "mailbox@outlook.com")).rejects.toMatchObject({ code: "expired" });
  expect(mocks.save).not.toHaveBeenCalled();
});
it("refuses cancellation during an active verification instead of silently clearing it", async () => {
  mocks.from.mockReturnValueOnce(query({ data: [], error: null })).mockReturnValueOnce(query({ data: { id: "hash" }, error: null }));
  await expect(cancelMailOAuthContinuation("owner", token)).rejects.toMatchObject({ code: "unavailable" });
});