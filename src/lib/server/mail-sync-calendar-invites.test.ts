// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { parseMessageCalendarInvites } from "./email-calendar-invites";

const m = vi.hoisted(() => ({ rpc: vi.fn(), route: vi.fn(), items: [] as unknown[], transport: "imap_smtp", provider: "imap" }));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  requireMailAccounts: () => {},
  claimMailAccount: async () => ({
    account: { id: "account", user_id: "owner", provider: m.provider, transport: m.transport, generation: 1, lease_id: "lease", import_since: "2026-10-01" },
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
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "eq", "not", "order", "limit", "update", "upsert", "range", "in"]) chain[name] = () => chain;
      chain.maybeSingle = async () => ({ data: null, error: null });
      chain.single = async () => ({ data: { id: "new-message" }, error: null });
      chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve({
        data: table === "email_account_folders" ? [{ id: "folder", provider_id: "INBOX", name: "Inbox", role: "inbox", cursor: {} }] : [],
        error: null,
      }).then(resolve);
      return chain;
    },
  }),
}));
import { syncMailAccount } from "./mail-sync";

const ics = (name: string) => readFileSync(join(__dirname, "__fixtures__", "calendar-invites", name), "utf8").replace(/\r?\n/g, "\r\n");

/** The MIME shape Google Calendar and Exchange send: an alternative with an inline text/calendar part plus invite.ics. */
function inviteMime(calendar: string, method: string) {
  const b64 = Buffer.from(calendar).toString("base64").replace(/.{76}/g, "$&\r\n");
  return Buffer.from([
    "From: Dana Organizer <dana@example.com>",
    "To: owner@example.org",
    "Subject: Invitation: Planning check-in",
    "Message-ID: <invite-1@example.com>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    "--mixed",
    'Content-Type: multipart/alternative; boundary="alt"',
    "",
    "--alt",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    "You have been invited.",
    "--alt",
    `Content-Type: text/calendar; charset=UTF-8; method=${method}`,
    "Content-Transfer-Encoding: 7bit",
    "",
    calendar,
    "--alt--",
    "",
    "--mixed",
    `Content-Type: application/ics; name="invite.ics"`,
    'Content-Disposition: attachment; filename="invite.ics"',
    "Content-Transfer-Encoding: base64",
    "",
    b64,
    "--mixed--",
    "",
  ].join("\r\n"));
}

beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockResolvedValue({ error: null });
  m.route.mockResolvedValue({ routed: true });
});

it.each([
  ["imap", "imap_smtp"],
  ["gmail", "gmail_api"],
  ["outlook", "graph"],
])("keeps the calendar part's method and bytes for %s import", async (provider, transport) => {
  m.provider = provider;
  m.transport = transport;
  m.items = [{ id: "invite-1", raw: inviteMime(ics("google-request.ics"), "REQUEST"), flags: [] }];
  await syncMailAccount("owner", "account");
  const [event, options] = m.route.mock.calls[0];
  const calendars = event.attachments.filter((a: { contentType: string }) => /calendar|ics/.test(a.contentType));
  expect(calendars.length).toBeGreaterThanOrEqual(1);
  expect(calendars.find((a: { contentType: string }) => a.contentType === "text/calendar")).toMatchObject({ calendarMethod: "REQUEST" });
  expect(options.account).toMatchObject({ id: "account", userId: "owner" });
  const invites = parseMessageCalendarInvites(event.attachments, options.attachmentBytesById, ["owner.alias@example.org"]);
  expect(invites).toEqual([expect.objectContaining({ method: "REQUEST", uid: "4k2v9q0d8l7s3f1h6m5n2p8r0t@google.com", attendee: expect.objectContaining({ partstat: "NEEDS-ACTION" }) })]);
  expect(event.text).not.toContain("BEGIN:VCALENDAR");
});

it("reads an Outlook cancellation from the same MIME shape", async () => {
  m.provider = "outlook";
  m.transport = "graph";
  m.items = [{ id: "cancel-1", raw: inviteMime(ics("google-cancel.ics"), "CANCEL"), flags: [] }];
  await syncMailAccount("owner", "account");
  const [event, options] = m.route.mock.calls[0];
  expect(parseMessageCalendarInvites(event.attachments, options.attachmentBytesById, [])[0]).toMatchObject({ method: "CANCEL", sequence: 1 });
});
