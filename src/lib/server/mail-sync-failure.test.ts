import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ createAdapter: vi.fn(), release: vi.fn() }));
vi.mock("./mail-accounts", async original => ({ ...await original<typeof import("./mail-accounts")>(), requireMailAccounts: () => {}, claimMailAccount: async () => ({ account: { id: "account", user_id: "owner", provider: "gmail", transport: "gmail_api" }, leaseId: "lease" }), releaseMailAccount: mocks.release }));
vi.mock("./mail-adapters", () => ({ createMailAdapter: mocks.createAdapter }));
vi.mock("./email-connectors", () => ({ ensureEmailRoute: vi.fn() }));
vi.mock("./email-inbound-routing", () => ({ routeInboundEmail: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: () => {
  let columns = "";
  const chain = { select: (value: string) => { columns = value; return chain; }, eq: () => chain, not: () => chain, order: () => chain, limit: () => chain, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: columns === "*" ? [{ id: "folder", provider_id: "all", name: "Mail", role: "all", cursor: {} }] : [], error: null }).then(resolve) };return chain;
} }) }));
import { syncMailAccount } from "./mail-sync";
import { MailAccountError } from "./mail-accounts";
beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());
it("reports authorization-stage failures using metadata and preserves the original failure for recovery", async () => {
  const error = new MailAccountError("private credential prose", 401);
  mocks.createAdapter.mockRejectedValue(error);
  await expect(syncMailAccount("owner", "account")).rejects.toBe(error);
  expect(console.error).toHaveBeenCalledExactlyOnceWith("[mail-sync] failed", { accountId: "account", phase: "authorization", kind: "authorization", status: 401 });
  expect(mocks.release).toHaveBeenCalledWith(expect.anything(), "lease", error, true, "reauth");
});
it("reports the provider batch-read phase without logging message bodies or token-bearing errors", async () => {
  const error = new MailAccountError("private provider prose", 503, 120000, "MAIL_PROVIDER_HTTP_403_INSUFFICIENT_PERMISSIONS");
  const close=vi.fn();
  mocks.createAdapter.mockResolvedValue({ folders: async () => [], batch: vi.fn().mockRejectedValue(error), close });
  await expect(syncMailAccount("owner", "account")).rejects.toBe(error);
  expect(console.error).toHaveBeenCalledExactlyOnceWith("[mail-sync] failed", { accountId: "account", phase: "batch_read", kind: "provider", status: 503, code: "MAIL_PROVIDER_HTTP_403_INSUFFICIENT_PERMISSIONS" });
  expect(close).toHaveBeenCalledOnce();
  // The panel is told why: Gmail refused for a missing permission, so the person reconnects.
  expect(mocks.release).toHaveBeenCalledWith(expect.anything(), "lease", error, true, "permission_missing");
});
