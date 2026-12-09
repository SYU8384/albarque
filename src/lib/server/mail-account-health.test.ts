import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: () => {
  const builder = { error: null, eq: () => builder };
  return { update: (value: unknown) => { mocks.update(value); return builder; } };
} }) }));
import { releaseMailAccount, type StoredMailAccount } from "./mail-accounts";
beforeEach(() => vi.clearAllMocks());
const account = { id: "account", user_id: "owner", generation: 1 } as StoredMailAccount;
it("makes a rejected IMAP login reconnectable without storing provider text", async () => {
  await releaseMailAccount(account, "lease", Object.assign(new Error("private-password-provider-text"), { authenticationFailed: true }));
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ status: "reauth_required", last_error: "Reconnect this account." }));
  expect(JSON.stringify(mocks.update.mock.calls)).not.toContain("private-password");
});
it("keeps a network timeout retryable and preserves the last successful sync timestamp", async () => {
  await releaseMailAccount(account, "lease", Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }), true);
  const update = mocks.update.mock.calls[0][0];
  expect(update).toMatchObject({ status: "connected", failure_count: 1 });
  expect(update).not.toHaveProperty("last_sync_at");
  expect(Date.parse(update.retry_at)).toBeGreaterThan(Date.now());
});
it("stores why a sync failed and clears it once a sync succeeds", async () => {
  await releaseMailAccount(account, "lease", new Error("private"), true, "rate_limited");
  expect(mocks.update.mock.calls[0][0]).toMatchObject({ last_error_reason: "rate_limited" });
  await releaseMailAccount(account, "lease", undefined, true);
  expect(mocks.update.mock.calls[1][0]).toMatchObject({ last_error: null, last_error_reason: null });
});
it("records a rejected sign-in as a reconnect reason whatever the caller passed", async () => {
  await releaseMailAccount(account, "lease", Object.assign(new Error("private"), { authenticationFailed: true }), true, "internal");
  expect(mocks.update.mock.calls[0][0]).toMatchObject({ last_error_reason: "reauth" });
});
