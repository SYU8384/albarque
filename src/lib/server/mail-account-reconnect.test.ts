import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  account: { id: "account", generation: 4, lease_until: null, provider_subject: "subject", failure_count: 31, retry_at: "2099-01-01T00:00:00Z", last_error: "Email synchronization failed. Retry later." } as Record<string, unknown>,
  writes: [] as Array<Record<string, unknown>>,
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: () => {
  let write: Record<string, unknown> | undefined;
  const builder = {
    select: () => write ? Promise.resolve({ data: [{ id: state.account.id }], error: null }) : builder,
    eq: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({ data: state.account, error: null }),
    update: (row: Record<string, unknown>) => { write = row; state.writes.push(row); return builder; },
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve),
  };
  return builder;
} }) }));
import { releaseMailAccount, saveMailAccount, type StoredMailAccount } from "./mail-accounts";
beforeEach(() => {
  state.writes = [];
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-08T13:00:00Z"));
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
it("reconnect resets accumulated failures so the next sync failure uses the initial delay", async () => {
  await saveMailAccount("owner", "gmail", "owner@example.com", { refreshToken: "replacement", subject: "subject" }, "account");
  const reconnected = { ...state.account, ...state.writes[0], user_id: "owner" } as StoredMailAccount;
  expect(reconnected).toMatchObject({ status: "connected", generation: 5, last_error: null, retry_at: null, failure_count: 0 });
  await releaseMailAccount(reconnected, "lease", new Error("fixture sync failure"));
  expect(state.writes[1]).toMatchObject({ failure_count: 1, retry_at: "2026-11-08T13:02:00.000Z" });
  for (const field of ["import_since", "last_sync_at", "enabled", "ai_enabled", "learning_source_enabled"]) expect(state.writes[0]).not.toHaveProperty(field);
});
