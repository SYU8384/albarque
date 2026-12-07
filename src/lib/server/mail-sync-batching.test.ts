// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), lookups: [] as Array<{ filters: unknown[][]; ids: string[] }>, release: vi.fn(), fail: false, rows: undefined as Array<{ provider_id: string; message_id: string }> | undefined, close: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: m.from, rpc: m.rpc }) }));
vi.mock("./mail-accounts", () => ({ requireMailAccounts: async () => {}, claimMailAccount: async () => ({ account: { user_id: "owner", id: "account", provider: "imap", generation: 1 }, leaseId: "lease" }), releaseMailAccount: m.release, MailAccountError: class extends Error {} }));
vi.mock("./mail-adapters", () => ({ createMailAdapter: async () => ({ folders: async () => [{ id: "remote-folder", name: "Inbox", role: "inbox" }], batch: async () => ({ cursor: "next", items: [{ id: "one", flags: ["seen"] }, { id: "two", flags: [], removed: true }, { id: "one", flags: [] }] }), close: m.close }) }));
vi.mock("./email-connectors", () => ({ ensureEmailRoute: vi.fn() }));
vi.mock("./email-inbound-routing", () => ({ routeInboundEmail: vi.fn() }));
import { syncMailAccount, loadExistingProviderMessageIds } from "./mail-sync";
beforeEach(() => {
  vi.clearAllMocks(); m.lookups.length = 0; m.fail = false; m.rows = undefined; m.rpc.mockResolvedValue({ error: null });
  m.from.mockImplementation((table: string) => {
    const filters: unknown[][] = []; let ids: string[] = [], single = false, rangeStart = 0, rangeEnd = 999;
    const query = { select: () => query, eq: (...args: unknown[]) => { filters.push(args); return query; }, not: () => query, order: () => query, limit: () => query, update: () => query, upsert: () => query, delete: () => query,
      in: (_key: string, values: string[]) => { ids = values; return query; }, range: (start: number, end: number) => { rangeStart = start; rangeEnd = end; return query; }, maybeSingle: () => { single = true; return query; },
      then: (resolve: (value: unknown) => unknown) => {
        if (table === "email_provider_messages") m.lookups.push({ filters, ids });
        const data = table === "email_account_folders" ? [{ id: "folder", provider_id: "remote-folder", name: "Inbox", role: "inbox", cursor: "old" }]
          : table === "email_provider_messages" ? single ? { message_id: "stored" } : (m.rows ?? ids.map(id => ({ provider_id: id, message_id: `stored-${id}` }))).slice(rangeStart, rangeEnd + 1) : [];
        return Promise.resolve({ data, error: table === "email_provider_messages" && m.fail ? { message: "lookup failed" } : null }).then(resolve);
      } };
    return query;
  });
});
it("looks up a provider batch once while preserving folder cursor commit and lease ownership", async () => {
  await syncMailAccount("owner", "account");
  expect(m.lookups).toHaveLength(1);
  expect(m.lookups[0].ids).toEqual(["one", "two"]);
  expect(m.lookups[0].filters).toEqual([["user_id", "owner"], ["account_id", "account"]]);
  const commit = m.rpc.mock.calls.find(([name]) => name === "om_commit_mail_batch");
  expect(commit?.[1]).toMatchObject({ p_user_id: "owner", p_account_id: "account", p_lease_id: "lease", p_generation: 1, p_cursor: "next", p_mappings: [{ provider_id: "one", message_id: "stored-one" }, { provider_id: "two", message_id: "stored-two", removed: true }, { provider_id: "one", message_id: "stored-one" }] });
  expect(m.close).toHaveBeenCalled();
  expect(m.release).toHaveBeenCalled();
});
it("does not commit a cursor when existing-message lookup fails", async () => {
  m.fail = true;
  await expect(syncMailAccount("owner", "account")).rejects.toThrow();
  expect(m.rpc.mock.calls.some(([name]) => name === "om_commit_mail_batch")).toBe(false);
  expect(m.close).toHaveBeenCalled();
  expect(m.release).toHaveBeenCalled();
});

it("bounds large mapping reads to 100 provider IDs and deduplicates input IDs", async () => {
  const ids = Array.from({ length: 250 }, (_, index) => `p-${index}`);
  const result = await loadExistingProviderMessageIds("owner", "account", [...ids, ids[0]]);
  expect(result.size).toBe(250);
  expect(m.lookups.map(call => call.ids.length)).toEqual([100, 100, 50]);
});
it("paginates existing folder copies instead of truncating the mapping set", async () => {
  m.rows = [...Array.from({ length: 1000 }, () => ({ provider_id: "one", message_id: "same" })), { provider_id: "two", message_id: "last" }];
  const result = await loadExistingProviderMessageIds("owner", "account", ["one", "two"]);
  expect(m.lookups).toHaveLength(2);
  expect(result.get("two")).toBe("last");
});
it("retains the original single-ID choice when legacy folder copies disagree", async () => {
  m.rows = [{ provider_id: "one", message_id: "first" }, { provider_id: "one", message_id: "second" }];
  const result = await loadExistingProviderMessageIds("owner", "account", ["one"]);
  expect(result.get("one")).toBe("stored");
  expect(m.lookups).toHaveLength(2);
  expect(m.lookups[1].filters).toContainEqual(["provider_id", "one"]);
});
it("does not issue a mapping read for an empty provider batch", async () => {
  expect(await loadExistingProviderMessageIds("owner", "account", [])).toEqual(new Map());
  expect(m.lookups).toHaveLength(0);
});
