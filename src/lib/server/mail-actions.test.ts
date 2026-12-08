import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  message: {} as Record<string, unknown> | null,
  mapping: null as Record<string, unknown> | null,
  mappingError: null as { message: string } | null,
  bulkMappings: [] as Array<{ message_id: string; provider_id: string; removed: boolean }>,
  batchReadState: vi.fn(),
  account: {} as Record<string, unknown>,
  queries: [] as Array<{ table: string; column: string; value: unknown }>,
  claim: vi.fn(), load: vi.fn(), release: vi.fn(), action: vi.fn(), close: vi.fn(),
  upserts: [] as unknown[],
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({
  from: (table: string) => {
    let removedFilter: boolean | undefined;
    let openedAtFilter: unknown;
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        mocks.queries.push({ table, column, value });
        if (column === "opened_at") openedAtFilter = value;
        if (column === "removed" && typeof value === "boolean") removedFilter = value;
        return builder;
      },
      order: (column: string, options: unknown) => { mocks.queries.push({ table, column, value: options }); return builder; },
      in: (column: string, value: unknown) => {
        mocks.queries.push({ table, column, value });
        return builder;
      },
      range: async () => ({ data: mocks.bulkMappings, error: mocks.mappingError }),
      limit: () => builder,
      lte: () => builder,
      upsert: async (rows: unknown) => { mocks.upserts.push(rows); return { error: null }; },
      maybeSingle: async () => table === "email_messages"
        ? { data: openedAtFilter === undefined || mocks.message?.opened_at === openedAtFilter ? mocks.message : null, error: null }
        : { data: removedFilter !== undefined && mocks.mapping?.removed !== removedFilter ? null : mocks.mapping, error: mocks.mappingError },
    };
    return builder;
  },
}) }));
vi.mock("./mail-accounts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./mail-accounts")>();
  return { ...original, loadMailAccount: mocks.load, claimMailAccount: mocks.claim,
    releaseMailAccount: mocks.release, requireMailAccounts: vi.fn() };
});
vi.mock("./mail-adapters", () => ({ createMailAdapter: async () => ({
  action: mocks.action, batchReadState: mocks.batchReadState, close: mocks.close,
}) }));
import { MailAccountError } from "./mail-accounts";
import { mirrorAccountMessageAction, mirrorBulkAccountReadState } from "./mail-actions";

beforeEach(() => {
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
  vi.clearAllMocks();
  mocks.message = { account_id: "account", provider: "gmail", gmail_message_id: "native-id", resend_email_id: "gmail:native-id" };
  mocks.account = { id: "account", provider: "gmail", transport: "gmail_api", legacy_connector_id: "connector", enabled: true, sync_actions: true };
  mocks.mapping = { provider_id: "native-id", removed: false, email_account_folders: { provider_id: "all", name: "Mail", role: "all" } };
  mocks.mappingError = null;
  mocks.bulkMappings = [];
  mocks.batchReadState.mockReset().mockResolvedValue(undefined);
  mocks.queries.length = 0;
  mocks.upserts.length = 0;
  mocks.load.mockImplementation(async () => mocks.account);
  mocks.claim.mockImplementation(async () => ({ account: mocks.account, leaseId: "lease" }));
  mocks.action.mockResolvedValue(undefined);
  mocks.close.mockResolvedValue(undefined);
  mocks.release.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

it.each(["read", "unread"] as const)("allows local %s for a retained message removed from its source mailbox", async (action) => {
  mocks.mapping!.removed = true;
  await expect(mirrorAccountMessageAction("owner", "message", action)).resolves.toEqual({ localOnly: true });
  expect(mocks.load).toHaveBeenCalledWith("owner", "account");
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(mocks.action).not.toHaveBeenCalled();
  for (const table of ["email_messages", "email_provider_messages"]) {
    expect(mocks.queries).toContainEqual({ table, column: "user_id", value: "owner" });
  }
  expect(mocks.queries).toContainEqual({ table: "email_provider_messages", column: "account_id", value: "account" });
});

it("prefers an active folder mapping over a removed membership", async () => {
  await mirrorAccountMessageAction("owner", "message", "read");
  expect(mocks.queries).toContainEqual({ table: "email_provider_messages", column: "removed", value: { ascending: true } });
  expect(mocks.action).toHaveBeenCalledWith({ id: "all", name: "Mail", role: "all" }, "native-id", "read", expect.anything());
  expect(mocks.release).toHaveBeenCalledWith(mocks.account, "lease", undefined);
});

it("keeps an unknown provider mapping blocked", async () => {
  mocks.mapping = null;
  await expect(mirrorAccountMessageAction("owner", "message", "read")).rejects.toThrow("Synchronize this account");
  expect(mocks.claim).not.toHaveBeenCalled();
});

it("does not mask a failed mapping lookup", async () => {
  mocks.mappingError = { message: "database unavailable" };
  mocks.mapping!.removed = true;
  await expect(mirrorAccountMessageAction("owner", "message", "read")).rejects.toThrow("Synchronize this account");
  expect(mocks.claim).not.toHaveBeenCalled();
});

it.each(["archive", "trash"] as const)("does not apply remote %s to a removed message", async (action) => {
  mocks.mapping!.removed = true;
  await expect(mirrorAccountMessageAction("owner", "message", action)).rejects.toThrow("Synchronize this account");
  expect(mocks.action).not.toHaveBeenCalled();
});

it("preserves the action-sync opt-out", async () => {
  mocks.account.sync_actions = false;
  await expect(mirrorAccountMessageAction("owner", "message", "read")).resolves.toEqual({ localOnly: true });
  expect(mocks.claim).not.toHaveBeenCalled();
});

it("queues the change when the account is busy, so it applies here now", async () => {
  mocks.claim.mockRejectedValue(new MailAccountError("busy", 409, undefined, "MAIL_ACCOUNT_LEASE_UNAVAILABLE"));
  await expect(mirrorAccountMessageAction("owner", "message", "archive")).resolves.toEqual({ localOnly: false, queued: true });
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.upserts).toEqual([[expect.objectContaining({ account_id: "account", message_id: "message", action: "archive", action_group: "location" })]]);
});

it("queues the change when the mailbox can't be reached", async () => {
  mocks.action.mockRejectedValue(new Error("socket hang up"));
  await expect(mirrorAccountMessageAction("owner", "message", "trash")).resolves.toEqual({ localOnly: false, queued: true });
  expect(mocks.upserts).toHaveLength(1);
  expect(mocks.release).toHaveBeenCalledWith(mocks.account, "lease", undefined);
});

it("propagates an active Gmail rejection and releases its lease", async () => {
  mocks.action.mockRejectedValue(new MailAccountError("Gmail rejected the update", 409));
  await expect(mirrorAccountMessageAction("owner", "message", "read")).rejects.toThrow("Gmail rejected the update");
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.release).toHaveBeenCalledWith(mocks.account, "lease", undefined);
});

it.each(["read", "unread"] as const)("retries %s when another message holds the account lease", async (action) => {
  mocks.claim.mockRejectedValueOnce(new MailAccountError(
    "Account is busy, disconnected, or waiting to retry.", 409, undefined, "MAIL_ACCOUNT_LEASE_UNAVAILABLE",
  ));
  await expect(mirrorAccountMessageAction("owner", "message", action)).resolves.toEqual({ localOnly: false });
  expect(mocks.claim).toHaveBeenCalledTimes(2);
  expect(mocks.action).toHaveBeenCalledOnce();
});

it.each(["read", "unread"] as const)("mirrors bulk Gmail %s under one lease and keeps local-only messages", async (action) => {
  const messages = ["first", "second", "retained", "unknown"].map(id => ({ id, account_id: "account" }));
  mocks.bulkMappings = [
    { message_id: "first", provider_id: "gmail-1", removed: false },
    { message_id: "second", provider_id: "gmail-2", removed: false },
    { message_id: "first", provider_id: "old-membership", removed: true },
    { message_id: "retained", provider_id: "removed", removed: true },
  ];

  const result = await mirrorBulkAccountReadState("owner", [...messages, { id: "local", account_id: null }], action);

  expect(result).toEqual(new Set(["local", "first", "second", "retained"]));
  expect(mocks.batchReadState).toHaveBeenCalledExactlyOnceWith(["gmail-1", "gmail-2"], action);
  expect(mocks.claim).toHaveBeenCalledExactlyOnceWith("owner", "account");
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(mocks.account, "lease");
  expect(mocks.queries).toContainEqual({ table: "email_provider_messages", column: "user_id", value: "owner" });
  expect(mocks.queries).toContainEqual({ table: "email_provider_messages", column: "message_id", value: messages.map(({ id }) => id) });
});

it("keeps provider failures separate from retained local copies in a Gmail batch", async () => {
  mocks.bulkMappings = [
    { message_id: "remote", provider_id: "gmail-1", removed: false },
    { message_id: "retained", provider_id: "removed", removed: true },
  ];
  mocks.batchReadState.mockRejectedValueOnce(new MailAccountError("Provider refused", 400));

  const result = await mirrorBulkAccountReadState("owner", [
    { id: "remote", account_id: "account" },
    { id: "retained", account_id: "account" },
  ], "read");

  expect(result).toEqual(new Set(["retained"]));
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(mocks.account, "lease");
});

it("queues a Gmail batch read change the mailbox could not take now", async () => {
  mocks.bulkMappings = [
    { message_id: "remote", provider_id: "gmail-1", removed: false },
    { message_id: "retained", provider_id: "removed", removed: true },
  ];
  mocks.batchReadState.mockRejectedValueOnce(new Error("Provider unavailable"));
  const result = await mirrorBulkAccountReadState("owner", [
    { id: "remote", account_id: "account" },
    { id: "retained", account_id: "account" },
  ], "read");
  expect(result).toEqual(new Set(["remote", "retained"]));
  expect(mocks.upserts).toEqual([[expect.objectContaining({ message_id: "remote", action: "read", action_group: "read" })]]);
});

it("skips a delayed read mirror if the message became unread while waiting for the lease", async () => {
  const openedAt = "2026-07-02T00:00:00.000Z";
  mocks.message!.opened_at = openedAt;
  mocks.claim.mockImplementationOnce(async () => {
    mocks.message!.opened_at = null;
    return { account: mocks.account, leaseId: "lease" };
  });

  await expect(mirrorAccountMessageAction("owner", "message", "read", { expectedOpenedAt: openedAt }))
    .resolves.toEqual({ localOnly: true });
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.release).toHaveBeenCalledWith(mocks.account, "lease", undefined);
});

function setGraphAccount() {
  mocks.account = { id: "account", provider: "outlook", transport: "graph", enabled: true, sync_actions: true };
  mocks.mapping = { provider_id: "graph-id", removed: false, email_account_folders: { provider_id: "inbox-id", name: "Inbox", role: "inbox" } };
}

it.each(["flag", "unflag", "spam", "not_spam", "restore"] as const)("mirrors %s to Gmail and IMAP accounts too", async (action) => {
  for (const transport of ["gmail_api", "imap_smtp"]) {
    setGraphAccount();
    mocks.account = { ...mocks.account, transport, provider: transport === "gmail_api" ? "gmail" : "imap" };
    await expect(mirrorAccountMessageAction("owner", "message", action)).resolves.toEqual({ localOnly: false });
  }
  expect(mocks.action).toHaveBeenCalledTimes(2);
  expect(mocks.action).toHaveBeenLastCalledWith({ id: "inbox-id", name: "Inbox", role: "inbox" }, "graph-id", action, expect.anything());
});

it.each(["restore", "not_spam"] as const)("moves Gmail mail back by its message id after it left the synced mailbox (%s)", async (action) => {
  setGraphAccount();
  mocks.account = { ...mocks.account, transport: "gmail_api", provider: "gmail" };
  mocks.mapping!.removed = true;
  await expect(mirrorAccountMessageAction("owner", "message", action)).resolves.toEqual({ localOnly: false });
});

it.each(["flag", "unflag", "spam", "not_spam", "restore"] as const)("mirrors %s to an Outlook account with mailbox actions on", async (action) => {
  setGraphAccount();
  await expect(mirrorAccountMessageAction("owner", "message", action)).resolves.toEqual({ localOnly: false });
  expect(mocks.action).toHaveBeenCalledWith({ id: "inbox-id", name: "Inbox", role: "inbox" }, "graph-id", action, expect.anything());
});

it("keeps Outlook commands local while mailbox actions are off", async () => {
  setGraphAccount();
  mocks.account.sync_actions = false;
  await expect(mirrorAccountMessageAction("owner", "message", "spam")).resolves.toEqual({ localOnly: true });
  expect(mocks.action).not.toHaveBeenCalled();
});

it.each(["restore", "not_spam"] as const)("moves Outlook mail back with its immutable id after it left the synced folders (%s)", async (action) => {
  setGraphAccount();
  mocks.mapping!.removed = true;
  await expect(mirrorAccountMessageAction("owner", "message", action)).resolves.toEqual({ localOnly: false });
  expect(mocks.action).toHaveBeenCalledWith(expect.anything(), "graph-id", action, expect.anything());
});

it("restores locally when the Outlook message no longer exists", async () => {
  setGraphAccount();
  mocks.mapping!.removed = true;
  mocks.action.mockRejectedValueOnce(new MailAccountError("Email provider request failed.", 404));
  await expect(mirrorAccountMessageAction("owner", "message", "restore")).resolves.toEqual({ localOnly: true });
});

it("still requires a live mapping to junk Outlook mail", async () => {
  setGraphAccount();
  mocks.mapping!.removed = true;
  await expect(mirrorAccountMessageAction("owner", "message", "spam")).rejects.toThrow("Synchronize this account");
});

it.each([null, "removed"] as const)("keeps an Outlook flag local without a live mailbox copy (%s)", async (state) => {
  setGraphAccount();
  if (state === null) mocks.mapping = null; else mocks.mapping!.removed = true;
  await expect(mirrorAccountMessageAction("owner", "message", "flag")).resolves.toEqual({ localOnly: true });
  expect(mocks.action).not.toHaveBeenCalled();
});

it("batches Outlook read state through the adapter", async () => {
  setGraphAccount();
  mocks.load.mockImplementation(async () => mocks.account);
  mocks.bulkMappings = [
    { message_id: "m1", provider_id: "g1", removed: false },
    { message_id: "m2", provider_id: "g2", removed: false },
  ];
  const successful = await mirrorBulkAccountReadState("owner", [{ id: "m1", account_id: "account" }, { id: "m2", account_id: "account" }], "read");
  expect(mocks.batchReadState).toHaveBeenCalledWith(["g1", "g2"], "read");
  expect([...successful].sort()).toEqual(["m1", "m2"]);
  expect(mocks.action).not.toHaveBeenCalled();
});
