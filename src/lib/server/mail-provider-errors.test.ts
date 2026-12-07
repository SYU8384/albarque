import { afterEach, expect, it, vi } from "vitest";
vi.mock("./mail-accounts", async original => ({ ...await original<typeof import("./mail-accounts")>(), accountCredentials: () => ({}), mailAccessToken: async () => "fixture-token" }));
import { createMailAdapter } from "./mail-adapters";
import type { StoredMailAccount } from "./mail-accounts";
const account = { id: "account", user_id: "owner", provider: "gmail", transport: "gmail_api", email: "fixture@example.com", status: "connected" } as StoredMailAccount;
afterEach(() => vi.unstubAllGlobals());
it("retains a safe provider failure code through the real adapter without changing backoff semantics", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { message: "private mailbox prose", errors: [{ reason: "insufficientPermissions" }] } }, { status: 403, headers: { "retry-after": "300" } })));
  const adapter = await createMailAdapter(account);
  await expect(adapter.batch({ id: "all", name: "Mail", role: "all" }, { historyId: "saved" }, "2026-10-01")).rejects.toMatchObject({ message: "Email provider request failed.", status: 503, retryAfterMs: 300000, code: "MAIL_PROVIDER_HTTP_403_INSUFFICIENT_PERMISSIONS" });
});
it("preserves reconnect-required behavior for rejected authorization", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { message: "private" } }, { status: 401 })));
  const adapter = await createMailAdapter(account);
  await expect(adapter.batch({ id: "all", name: "Mail", role: "all" }, { historyId: "saved" }, "2026-10-01")).rejects.toMatchObject({ status: 401, code: "MAIL_PROVIDER_HTTP_401" });
});
