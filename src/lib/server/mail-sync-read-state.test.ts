// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ rpc: vi.fn(), route: vi.fn(), items: [] as unknown[] }));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  requireMailAccounts: () => {},
  claimMailAccount: async () => ({
    account: { id: "account", user_id: "owner", provider: "imap", transport: "imap_smtp", generation: 1, lease_id: "lease", import_since: "2026-10-01" },
    leaseId: "lease",
  }),
  releaseMailAccount: vi.fn(),
}));
vi.mock("./mail-adapters", () => ({
  createMailAdapter: async () => ({
    folders: async () => [{ id: "INBOX", name: "Inbox", role: "inbox" }],
    batch: async () => ({ cursor: { after: 0 }, items: m.items }),
    close: async () => {},
  }),
}));
vi.mock("./email-connectors", () => ({ ensureEmailRoute: async () => ({ route_key: "route" }) }));
vi.mock("./email-inbound-routing", () => ({ routeInboundEmail: m.route }));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    rpc: m.rpc,
    from: (table: string) => {
      let ids: string[] = [];
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "eq", "not", "order", "limit", "update", "upsert", "range"]) chain[name] = () => chain;
      chain.in = (_key: string, values: string[]) => { ids = values; return chain; };
      chain.maybeSingle = async () => ({ data: null, error: null });
      chain.single = async () => ({ data: { id: "new-message" }, error: null });
      chain.then = (resolve: (value: unknown) => unknown) => {
        const data = table === "email_account_folders"
          ? [{ id: "folder", provider_id: "INBOX", name: "Inbox", role: "inbox", cursor: {} }]
          : table === "email_provider_messages"
            ? ids.filter((id) => id.startsWith("known")).map((id) => ({ provider_id: id, message_id: `stored-${id}` }))
            : [];
        return Promise.resolve({ data, error: null }).then(resolve);
      };
      return chain;
    },
  }),
}));
import { syncMailAccount } from "./mail-sync";

const raw = Buffer.from("From: a@example.com\r\nSubject: Hi\r\n\r\nhello");
beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockResolvedValue({ error: null });
  m.route.mockResolvedValue({ routed: true });
});

it("stores a new message read when the provider already shows it read", async () => {
  m.items = [
    { id: "new-read", raw, flags: ["\\Seen"], read: true, receivedAt: "2026-10-17T00:00:00Z" },
    { id: "new-unread", raw, flags: [], read: false, receivedAt: "2026-10-17T00:00:00Z" },
    { id: "new-unknown", raw, flags: [], receivedAt: "2026-10-17T00:00:00Z" },
  ];
  await syncMailAccount("owner", "account");
  const events = m.route.mock.calls.map(([event]) => event);
  expect(events.map((event) => event.providerRead)).toEqual([true, false, undefined]);
  expect(events[2]).not.toHaveProperty("providerRead");
});

it("passes observed read state to the batch commit and leaves removals unknown", async () => {
  m.items = [
    { id: "known-read", raw, flags: ["\\Seen"], read: true },
    { id: "known-unread", raw, flags: [], read: false },
    { id: "known-gone", flags: [], removed: true },
    { id: "known-unknown", raw, flags: [] },
  ];
  await syncMailAccount("owner", "account");
  expect(m.route).not.toHaveBeenCalled();
  const commit = m.rpc.mock.calls.find(([name]) => name === "om_commit_mail_batch");
  expect(commit?.[1].p_mappings).toEqual([
    { provider_id: "known-read", message_id: "stored-known-read", flags: ["\\Seen"], read: true, removed: false },
    { provider_id: "known-unread", message_id: "stored-known-unread", flags: [], read: false, removed: false },
    { provider_id: "known-gone", message_id: "stored-known-gone", flags: [], read: null, removed: true },
    { provider_id: "known-unknown", message_id: "stored-known-unknown", flags: [], read: null, removed: false },
  ]);
});
