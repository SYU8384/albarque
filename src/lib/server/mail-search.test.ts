import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  claim: vi.fn(),
  release: vi.fn(),
  adapter: undefined as undefined | { search?: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> },
  importMail: vi.fn(),
  existing: vi.fn(),
  map: vi.fn(),
  rpc: vi.fn(),
  folders: [] as Array<{ id: string; provider_id: string; role: string }>,
  rows: [] as Array<Record<string, unknown>>,
  queries: [] as Array<{ table: string; filters: Array<[string, unknown]> }>,
}));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  requireMailAccounts: () => undefined,
  loadMailAccount: mocks.load,
  claimMailAccount: mocks.claim,
  releaseMailAccount: mocks.release,
}));
vi.mock("./mail-adapters", async (original) => ({
  ...(await original<typeof import("./mail-adapters")>()),
  createMailAdapter: async () => mocks.adapter,
}));
vi.mock("./mail-sync", () => ({ importAccountMail: mocks.importMail, loadExistingProviderMessageIds: mocks.existing }));
vi.mock("./email-inbox-projection", () => ({ mapInboxMessageRows: mocks.map }));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      const query = { table, filters: [] as Array<[string, unknown]> };
      mocks.queries.push(query);
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (column: string, value: unknown) => { query.filters.push([column, value]); return chain; },
        in: (column: string, value: unknown) => { query.filters.push([column, value]); return chain; },
        then: (resolve: (value: unknown) => void) => resolve({ data: table === "email_account_folders" ? mocks.folders : mocks.rows, error: null }),
      };
      return chain;
    },
  }),
}));

import { MailAccountError } from "./mail-accounts";
import { searchMailAccountMailbox } from "./mail-search";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const stored = (transport = "gmail_api") => ({ id: ACCOUNT_ID, user_id: "owner", provider: transport === "graph" ? "outlook" : "gmail", transport, generation: 3, lease_id: "lease" });
const match = (id: string, extra: Record<string, unknown> = {}) => ({ id, raw: Buffer.from("x"), flags: [] as string[], folderId: "all", ...extra });

describe("searchMailAccountMailbox", () => {
  beforeEach(() => {
    mocks.load.mockReset().mockImplementation(async (userId: string) => {
      if (userId !== "owner") throw new MailAccountError("Account not found.", 404);
      return stored();
    });
    mocks.claim.mockReset().mockResolvedValue({ account: stored(), leaseId: "lease" });
    mocks.release.mockReset().mockResolvedValue(undefined);
    mocks.adapter = { search: vi.fn(), close: vi.fn() };
    mocks.importMail.mockReset();
    mocks.existing.mockReset().mockResolvedValue(new Map());
    mocks.map.mockReset().mockImplementation(async (_user: string, rows: Array<{ id: string; received_at: string }>) =>
      rows.map(row => ({ id: row.id, receivedAt: row.received_at })));
    mocks.rpc.mockReset().mockResolvedValue({ data: 1, error: null });
    mocks.folders = [{ id: "folder-all", provider_id: "all", role: "all" }];
    mocks.rows = [];
    mocks.queries = [];
    process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL = "true";
  });

  it("refuses another owner's account before claiming it or calling the provider", async () => {
    await expect(searchMailAccountMailbox("intruder", ACCOUNT_ID, "invoice")).rejects.toMatchObject({ status: 404 });
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.adapter!.search).not.toHaveBeenCalled();
  });

  it("refuses an empty query and legacy forwarding accounts", async () => {
    await expect(searchMailAccountMailbox("owner", ACCOUNT_ID, "  ")).rejects.toMatchObject({ status: 400 });
    mocks.load.mockResolvedValue(stored("legacy_smtp"));
    await expect(searchMailAccountMailbox("owner", ACCOUNT_ID, "invoice")).rejects.toMatchObject({ status: 409, code: "MAIL_SEARCH_UNSUPPORTED" });
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it("asks to try again when a sync or another search holds the account", async () => {
    mocks.claim.mockRejectedValue(new MailAccountError("busy", 409, undefined, "MAIL_ACCOUNT_LEASE_UNAVAILABLE"));
    await expect(searchMailAccountMailbox("owner", ACCOUNT_ID, "invoice")).rejects.toMatchObject({ status: 429, code: "MAIL_SEARCH_RATE_LIMITED" });
    expect(mocks.adapter!.search).not.toHaveBeenCalled();
  });

  it("surfaces a provider 429 as try again, and releases the lease with it", async () => {
    const limited = new MailAccountError("Email provider request failed.", 503, 90000, undefined, 429);
    mocks.adapter!.search!.mockRejectedValue(limited);
    await expect(searchMailAccountMailbox("owner", ACCOUNT_ID, "invoice")).rejects.toMatchObject({ status: 429, code: "MAIL_SEARCH_RATE_LIMITED", retryAfterMs: 90000 });
    expect(mocks.release).toHaveBeenCalledWith(expect.objectContaining({ id: ACCOUNT_ID }), "lease", limited);
    expect(mocks.adapter!.close).toHaveBeenCalled();
  });

  it("releases the lease without marking the account failed when the search itself fails", async () => {
    mocks.adapter!.search!.mockRejectedValue(new MailAccountError("Email provider request failed.", 503, 120000, undefined, 400));
    await expect(searchMailAccountMailbox("owner", ACCOUNT_ID, "invoice")).rejects.toMatchObject({ status: 503 });
    expect(mocks.release).toHaveBeenCalledWith(expect.anything(), "lease", undefined);
  });

  it("imports new matches untriaged in their Gmail mailbox state, reuses known ones and returns rows newest first", async () => {
    mocks.adapter!.search!.mockResolvedValue([
      match("new-inbox", { flags: ["INBOX"], read: false }),
      match("known"),
      match("new-archived", { flags: ["CATEGORY_UPDATES"], read: true }),
    ]);
    mocks.existing.mockResolvedValue(new Map([["known", "msg-known"]]));
    mocks.importMail.mockImplementation(async (_account: unknown, item: { id: string }) => "msg-" + item.id);
    mocks.rows = [
      { id: "msg-new-inbox", received_at: "2023-01-01T00:00:00Z" },
      { id: "msg-known", received_at: "2025-01-01T00:00:00Z" },
      { id: "msg-new-archived", received_at: "2022-01-01T00:00:00Z" },
    ];
    const result = await searchMailAccountMailbox("owner", ACCOUNT_ID, ' "invoice" ');
    expect(mocks.adapter!.search).toHaveBeenCalledWith("invoice", 25);
    expect(mocks.importMail).toHaveBeenCalledTimes(2);
    expect(mocks.importMail).toHaveBeenCalledWith(expect.objectContaining({ id: ACCOUNT_ID }), expect.objectContaining({ id: "new-inbox" }), "all", { searchImport: { placement: "inbox" } });
    expect(mocks.importMail).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "new-archived" }), "all", { searchImport: { placement: "archived" } });
    expect(mocks.rpc).toHaveBeenCalledWith("om_record_mail_search_mappings", {
      p_account_id: ACCOUNT_ID, p_user_id: "owner", p_lease_id: "lease", p_generation: 3,
      p_mappings: [
        { folder_id: "folder-all", provider_id: "new-inbox", message_id: "msg-new-inbox", flags: ["INBOX"], read: false },
        { folder_id: "folder-all", provider_id: "new-archived", message_id: "msg-new-archived", flags: ["CATEGORY_UPDATES"], read: true },
      ],
    });
    expect(result).toEqual({ imported: 2, messages: [
      { id: "msg-known", receivedAt: "2025-01-01T00:00:00Z" },
      { id: "msg-new-inbox", receivedAt: "2023-01-01T00:00:00Z" },
      { id: "msg-new-archived", receivedAt: "2022-01-01T00:00:00Z" },
    ] });
    // Every read is scoped to the owner, and rows are read for exactly the matched messages.
    for (const query of mocks.queries) expect(query.filters).toContainEqual(["user_id", "owner"]);
    expect(mocks.queries.find(query => query.table === "email_messages")?.filters).toContainEqual(["id", ["msg-new-inbox", "msg-known", "msg-new-archived"]]);
    expect(mocks.release).toHaveBeenCalledWith(expect.anything(), "lease", undefined);
  });

  it("uses the Outlook folder role and leaves out junk and deleted mail", async () => {
    const graph = stored("graph");
    mocks.load.mockResolvedValue(graph);
    mocks.claim.mockResolvedValue({ account: graph, leaseId: "lease" });
    mocks.folders = [
      { id: "f-inbox", provider_id: "inbox-id", role: "inbox" },
      { id: "f-archive", provider_id: "archive-id", role: "archive" },
      { id: "f-junk", provider_id: "junk-id", role: "junk" },
      { id: "f-trash", provider_id: "trash-id", role: "trash" },
    ];
    mocks.adapter!.search!.mockResolvedValue([
      match("a", { folderId: "inbox-id" }), match("b", { folderId: "archive-id" }),
      match("c", { folderId: "junk-id" }), match("d", { folderId: "trash-id" }), match("e", { folderId: "unknown" }),
    ]);
    mocks.importMail.mockImplementation(async (_account: unknown, item: { id: string }) => "msg-" + item.id);
    await searchMailAccountMailbox("owner", ACCOUNT_ID, "budget");
    expect(mocks.importMail.mock.calls.map(call => [call[1].id, call[2], call[3].searchImport.placement])).toEqual([
      ["a", "inbox", "inbox"], ["b", "archive", "archived"], ["e", "custom", "archived"],
    ]);
    // A match in a folder Albarque has not stored yet is imported without a provider mapping.
    expect(mocks.rpc.mock.calls[0][1].p_mappings.map((mapping: { provider_id: string }) => mapping.provider_id)).toEqual(["a", "b"]);
  });

  it("returns at most 25 matches", async () => {
    mocks.adapter!.search!.mockResolvedValue(Array.from({ length: 40 }, (_, index) => match("m" + index)));
    mocks.importMail.mockImplementation(async (_account: unknown, item: { id: string }) => "msg-" + item.id);
    await searchMailAccountMailbox("owner", ACCOUNT_ID, "x");
    expect(mocks.importMail).toHaveBeenCalledTimes(25);
  });
});
