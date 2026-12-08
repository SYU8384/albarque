// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  transport: "graph", role: "inbox", commitError: null as { message: string } | null,
  close: vi.fn(), rpc: vi.fn(), closeRemoved: vi.fn(), reopen: vi.fn(),
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({
  rpc: async (...args: unknown[]) => { m.rpc(...args); return { error: args[0] === "om_commit_mail_batch" ? m.commitError : null }; },
  from: (table: string) => {
    let ids: string[] = [];
    const query = {
      select: () => query, eq: () => query, not: () => query, order: () => query, limit: () => query, update: () => query, upsert: () => query,
      in: (_key: string, values: string[]) => { ids = values; return query; }, range: () => query, maybeSingle: () => query,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({
        data: table === "email_account_folders" ? [{ id: "folder", provider_id: "remote-inbox", name: "Inbox", role: m.role, cursor: {} }]
          : table === "email_provider_messages" ? ids.filter(id => id !== "unknown").map(id => ({ provider_id: id, message_id: `stored-${id}` })) : [],
        error: null,
      }).then(resolve),
    };
    return query;
  },
}) }));
vi.mock("./mail-accounts", () => ({
  requireMailAccounts: () => {}, releaseMailAccount: vi.fn(), MailAccountError: class extends Error {},
  claimMailAccount: async () => ({ account: { user_id: "owner", id: "account", provider: "outlook", transport: m.transport, generation: 1 }, leaseId: "lease" }),
}));
vi.mock("./mail-adapters", () => ({ createMailAdapter: async () => ({
  folders: async () => [{ id: "remote-inbox", name: "Inbox", role: m.role }],
  batch: async () => ({ cursor: { url: "next" }, items: [
    { id: "kept", flags: [] }, { id: "moved", flags: [], removed: true }, { id: "unknown", flags: [], removed: true },
  ] }),
  close: m.close,
}) }));
vi.mock("./email-connectors", () => ({ ensureEmailRoute: vi.fn() }));
vi.mock("./email-inbound-routing", () => ({ routeInboundEmail: vi.fn() }));
vi.mock("./email-gmail-archive", () => ({ closeMailRemovedFromProviderInbox: m.closeRemoved, reopenMailBackInProviderInbox: m.reopen }));
vi.mock("./mail-notifications", () => ({ notifyNewMail: vi.fn() }));
import { syncMailAccount } from "./mail-sync";

beforeEach(() => {
  vi.clearAllMocks();
  m.transport = "graph"; m.role = "inbox"; m.commitError = null;
  m.closeRemoved.mockResolvedValue({ closed: 1 });
});

it("closes Needs action for known Outlook mail that left the Inbox, after the batch commits", async () => {
  await syncMailAccount("owner", "account");
  expect(m.closeRemoved).toHaveBeenCalledExactlyOnceWith("owner", "graph", ["stored-moved"], expect.anything(), expect.anything());
  const commitOrder = m.rpc.mock.invocationCallOrder[m.rpc.mock.calls.findIndex(([name]) => name === "om_commit_mail_batch")];
  expect(commitOrder).toBeLessThan(m.closeRemoved.mock.invocationCallOrder[0]);
});

it("leaves removals from another Outlook folder alone", async () => {
  m.role = "archive";
  await syncMailAccount("owner", "account");
  expect(m.closeRemoved).not.toHaveBeenCalled();
});

it("closes Needs action for known IMAP mail that left INBOX", async () => {
  m.transport = "imap_smtp";
  await syncMailAccount("owner", "account");
  expect(m.closeRemoved).toHaveBeenCalledExactlyOnceWith("owner", "imap_smtp", ["stored-moved"], expect.anything(), expect.anything());
});

it("closes Needs action for known Gmail mail without the INBOX label", async () => {
  m.transport = "gmail_api"; m.role = "all";
  await syncMailAccount("owner", "account");
  expect(m.closeRemoved).toHaveBeenCalledExactlyOnceWith("owner", "gmail_api", ["stored-kept", "stored-moved"], expect.anything(), expect.anything());
});

it("closes nothing when the batch commit is rejected", async () => {
  m.commitError = { message: "lease lost" };
  await expect(syncMailAccount("owner", "account")).rejects.toThrow("commit rejected");
  expect(m.closeRemoved).not.toHaveBeenCalled();
});

it("keeps synchronizing when closing fails", async () => {
  m.closeRemoved.mockRejectedValueOnce(new Error("conflict"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(syncMailAccount("owner", "account")).resolves.toMatchObject({ folders: 1 });
});

it("returns mail that is back in the Outlook Inbox to the Inbox here", async () => {
  await syncMailAccount("owner", "account");
  expect(m.reopen).toHaveBeenCalledExactlyOnceWith("owner", "graph", ["stored-kept"], expect.anything());
});
