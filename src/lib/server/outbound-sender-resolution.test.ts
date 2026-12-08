import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendEmailDraft } from "./email-drafts";
import { accountSendReceipt } from "@/lib/email-accounts";
import type { EmailSendClaimRow } from "./email-service-types";
import type { OutboundTransport } from "./outbound-sender";
import { createSupabaseAdmin } from "./supabase-admin";
import { draftSendingProvider, resolveOutboundSender } from "./outbound-sender-resolver";

/**
 * Pins which transport sends a claimed draft in every supported configuration. The table drives the
 * whole send through `sendEmailDraft` with fake transports, so it holds the behaviour fixed across a
 * refactor of how the transport is chosen.
 */
type Row = Record<string, unknown>;
const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(),
  gmailApi: vi.fn(), smtpRelay: vi.fn(), resend: vi.fn(),
  accountAdapter: vi.fn(), accountSend: vi.fn(), smtpClient: vi.fn(), smtpSend: vi.fn(),
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("./secret-crypto", () => ({ decryptSecret: (s: string) => s, encryptSecret: (s: string) => s }));
vi.mock("./user-data-keys", () => ({
  encryptForUser: async (_user: string, s: string) => s, decryptForUser: async (_user: string, s: string) => s,
}));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: async () => ({ emailDraftingPreferences: {} }) }));
vi.mock("./email-learning", () => ({ enqueueSentEmailLearning: async () => { } }));
vi.mock("./gmail-outbound", () => ({
  GmailApiSendError: class GmailApiSendError extends Error { status = 0; },
  sendGmailApiMessage: mocks.gmailApi,
}));
vi.mock("./resend-outbound", () => ({ sendResendThreadedReply: mocks.resend }));
vi.mock("./smtp-relay", async original => ({
  ...await original<typeof import("./smtp-relay")>(),
  sendThreadedReply: mocks.smtpRelay,
}));
vi.mock("./mail-adapters", async original => ({
  ...await original<typeof import("./mail-adapters")>(),
  createMailAdapter: mocks.accountAdapter,
  smtpClient: mocks.smtpClient,
}));

const draftId = "30000000-0000-4000-8000-000000000001";
const mailbox = "40000000-0000-4000-8000-00000000000a";
let rows: Record<string, Row[]>;

function fixtureTable(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  let writes: Row | undefined;
  const execute = () => {
    const matches = (rows[table] ?? []).filter(row => filters.every(filter => filter(row)));
    if (writes) for (const row of matches) Object.assign(row, writes);
    return matches;
  };
  const query = {
    select: () => query, order: () => query, limit: () => query,
    eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return query; },
    in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return query; },
    not: (key: string, _op: string, value: unknown) => { filters.push(row => (row[key] ?? null) !== value); return query; },
    update: (patch: Row) => { writes = patch; return query; },
    single: async () => { const list = execute(); return { data: list[0] ?? null, error: list.length === 1 ? null : { message: "Expected one row" } }; },
    maybeSingle: async () => ({ data: execute()[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: execute(), error: null }).then(resolve),
  };
  return query;
}

function rpc(name: string, args: Row) {
  const draft = rows.email_drafts[0];
  const ok = (data: unknown) => Promise.resolve({ data, error: null });
  if (name === "om_claim_mail_account") return ok(rows.email_accounts.filter(row => row.id === args.p_account_id && row.user_id === args.p_user_id));
  if (["om_claim_email_draft_send", "om_approval_claim_send", "om_claim_independent_smtp_send"].includes(name)) {
    if (draft.state !== "draft" && draft.state !== "failed") return ok([]);
    draft.state = "sending";
    return ok([{ ...draft, draft_id: draft.id, attempt_id: "attempt", after_send: "waiting" }]);
  }
  if (name === "om_mark_email_draft_send_unknown") draft.state = "delivery_unknown";
  if (name === "om_fail_email_draft_send") draft.state = "failed";
  if (name === "om_finalize_email_draft_send" || name === "om_finalize_independent_smtp_send") {
    draft.state = "sent"; draft.sent_message_id = args.p_provider_message_id;
  }
  return ok([{ id: "attempt", draft_id: draft.id, user_id: draft.user_id, completed_at: "2026-12-01T00:00:00.000Z" }]);
}

const legacyConnector = (patch: Row = {}): Row => ({
  id: "connector", user_id: "alice", provider: "gmail", from_email: "owner@gmail.example", status: "configured",
  smtp_host: "smtp.gmail.com", smtp_port: 465, smtp_secure: true,
  encrypted_smtp_username: null, encrypted_smtp_password: null, last_error: null, updated_at: "", ...patch,
});
const freshToken = () => new Date(Date.now() + 600_000).toISOString();
const appPassword = { encrypted_smtp_username: "owner@gmail.example", encrypted_smtp_password: "app-password" };
const gmailOAuth = (refresh: string | null) => ({
  auth_method: "oauth", encrypted_oauth_refresh_token: refresh,
  encrypted_oauth_access_token: "cached-access", oauth_access_token_expires_at: freshToken(),
});

type Setup = {
  env?: { multiAccount?: boolean; independentSmtp?: boolean; additionalProviders?: boolean };
  draft?: Row;
  connector?: Row | null;
  account?: Row;
  identity?: boolean;
};

function seed(setup: Setup) {
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", setup.env?.multiAccount ? "true" : "false");
  vi.stubEnv("ALBARQUE_INDEPENDENT_SMTP", setup.env?.independentSmtp ? "true" : "false");
  vi.stubEnv("ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS", setup.env?.additionalProviders ? "true" : "false");
  const from = String(setup.draft?.from_email ?? setup.connector?.from_email ?? setup.account?.email ?? "owner@gmail.example");
  rows = {
    email_drafts: [{
      id: draftId, user_id: "alice", provider: "gmail", from_email: from, state: "draft", draft_kind: "reply",
      to_email: "customer@example.net", to_emails: ["customer@example.net"], cc_emails: [], bcc_emails: [], reply_mode: "reply_all",
      subject: "Re: Hello", suggested_reply: "Reviewed body", original_message_id: "<question@example.net>",
      original_references_header: ["<root@example.net>"], updated_at: "reviewed", account_id: null,
      smtp_identity_id: null, smtp_profile_revision: null, ...setup.draft,
    }],
    email_connectors: setup.connector ? [setup.connector] : [],
    email_accounts: setup.account ? [setup.account] : [],
    email_sending_identities: setup.identity ? [{
      id: "identity", user_id: "alice", account_id: setup.draft?.account_id ?? null, profile_id: "relay", email: from,
      display_name: "Brand Support", reply_to: null, enabled: true, ownership_verified_at: "2026-01-01", accepted_revision: "rev",
    }] : [],
    email_smtp_profiles: setup.identity ? [{
      id: "relay", user_id: "alice", revision: "rev", enabled: true, verified_at: "2026-01-01", port: 465,
      hostname: "relay.example", encrypted_credentials: JSON.stringify({ username: "relay-user", password: "relay-password" }),
    }] : [],
    email_draft_attachments: [],
  };
}

const gmailAccount = (patch: Row = {}): Row => ({
  id: mailbox, user_id: "alice", provider: "gmail", transport: "gmail_api", status: "connected", enabled: true,
  email: "owner@gmail.example", generation: 1, encrypted_credentials: JSON.stringify({ accessToken: "fixture" }), ...patch,
});

type Transport = OutboundTransport;
const transportMocks: Record<Transport, () => ReturnType<typeof vi.fn>> = {
  gmail_connector: () => mocks.gmailApi, legacy_smtp: () => mocks.smtpRelay, resend: () => mocks.resend,
  mail_account: () => mocks.accountSend, independent_smtp: () => mocks.smtpSend,
};

const rpcCall = (name: string) => mocks.rpc.mock.calls.find(([called]) => called === name)?.[1] as Row | undefined;
const rpcNames = () => mocks.rpc.mock.calls.map(([name]) => name);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.from.mockImplementation(fixtureTable);
  mocks.rpc.mockImplementation(rpc);
  mocks.gmailApi.mockResolvedValue("gmail-api-id");
  mocks.smtpRelay.mockResolvedValue("<smtp-relay-id@example>");
  mocks.resend.mockResolvedValue("resend-id");
  mocks.accountSend.mockResolvedValue({ id: "account-native-id", accepted: true });
  mocks.accountAdapter.mockImplementation(async () => ({ send: mocks.accountSend, close: async () => { } }));
  mocks.smtpSend.mockResolvedValue({ accepted: ["customer@example.net"], messageId: "<independent-id@example>" });
  mocks.smtpClient.mockResolvedValue({ sendMail: mocks.smtpSend, close: () => { } });
});
afterEach(() => vi.unstubAllEnvs());

type Resolution = {
  name: string;
  setup: Setup;
  transport: Transport;
  method: "smtp" | "resend";
  claim: string;
  finalize: string;
  receipt: string;
};
const plainClaim = { claim: "om_claim_email_draft_send", finalize: "om_finalize_email_draft_send" };
const smtpClaim = { claim: "om_claim_independent_smtp_send", finalize: "om_finalize_independent_smtp_send" };
const outlookAccount = gmailAccount({
  provider: "outlook", transport: "graph", email: "owner@outlook.example",
  encrypted_credentials: JSON.stringify({ accessToken: "fixture", scopes: "https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send" }),
});

/** Every configuration that can send, and the one transport that sends it. */
const resolutionTable: Resolution[] = [
  { name: "a legacy Gmail OAuth connector with a refresh token", setup: { connector: legacyConnector(gmailOAuth("refresh")) },
    transport: "gmail_connector", method: "smtp", ...plainClaim, receipt: "gmail-api-id" },
  // The attempt is recorded as "resend" because no refresh token is stored, although Gmail sends it.
  { name: "a legacy Gmail OAuth connector holding only an access token", setup: { connector: legacyConnector(gmailOAuth(null)) },
    transport: "gmail_connector", method: "resend", ...plainClaim, receipt: "gmail-api-id" },
  { name: "a legacy Gmail app-password connector", setup: { connector: legacyConnector(appPassword) },
    transport: "legacy_smtp", method: "smtp", ...plainClaim, receipt: "<smtp-relay-id@example>" },
  { name: "a legacy Outlook app-password connector", setup: {
    draft: { provider: "outlook", from_email: "owner@outlook.example" },
    connector: legacyConnector({ ...appPassword, provider: "outlook", from_email: "owner@outlook.example", smtp_host: "smtp-mail.outlook.com", smtp_port: 587, smtp_secure: false }),
  }, transport: "legacy_smtp", method: "smtp", ...plainClaim, receipt: "<smtp-relay-id@example>" },
  { name: "a legacy Outlook OAuth connector", setup: {
    draft: { provider: "outlook", from_email: "owner@outlook.example" },
    connector: legacyConnector({ ...gmailOAuth("refresh"), provider: "outlook", from_email: "owner@outlook.example" }),
  }, transport: "legacy_smtp", method: "smtp", ...plainClaim, receipt: "<smtp-relay-id@example>" },
  { name: "a legacy connector without credentials", setup: { connector: legacyConnector() },
    transport: "resend", method: "resend", ...plainClaim, receipt: "resend-id" },
  { name: "an account-bound draft while multi-account mail is off", setup: {
    draft: { account_id: mailbox }, account: gmailAccount(), connector: legacyConnector(appPassword),
  }, transport: "legacy_smtp", method: "smtp", ...plainClaim, receipt: "<smtp-relay-id@example>" },
  { name: "a Gmail account-bound draft with multi-account mail", setup: {
    env: { multiAccount: true }, draft: { account_id: mailbox }, account: gmailAccount(), connector: legacyConnector(appPassword),
  }, transport: "mail_account", method: "smtp", ...plainClaim, receipt: accountSendReceipt(mailbox, "account-native-id") },
  { name: "an Outlook account-bound draft with multi-account mail", setup: {
    env: { multiAccount: true, additionalProviders: true },
    draft: { account_id: mailbox, provider: "outlook", from_email: "owner@outlook.example" }, account: outlookAccount,
  }, transport: "mail_account", method: "smtp", ...plainClaim, receipt: accountSendReceipt(mailbox, "account-native-id") },
  { name: "an independent SMTP identity bound to a mailbox", setup: {
    env: { multiAccount: true, independentSmtp: true },
    draft: { account_id: mailbox, smtp_identity_id: "identity", smtp_profile_revision: "rev", from_email: "support@brand.example" },
    account: gmailAccount(), identity: true,
  }, transport: "independent_smtp", method: "smtp", ...smtpClaim, receipt: accountSendReceipt(mailbox, "<independent-id@example>") },
  { name: "a standalone independent SMTP identity", setup: {
    env: { multiAccount: true, independentSmtp: true },
    draft: { smtp_identity_id: "identity", smtp_profile_revision: "rev", from_email: "support@brand.example" }, identity: true,
  }, transport: "independent_smtp", method: "smtp", ...smtpClaim, receipt: "<independent-id@example>" },
];

type Refusal = { name: string; setup: Setup; message: RegExp; state: string };
/** Configurations that cannot send. Each is refused before any transport is contacted. */
const refusalTable: Refusal[] = [
  { name: "no configured Gmail connector", setup: { connector: null }, message: /No configured Gmail sender/, state: "failed" },
  { name: "no configured Outlook connector", setup: { draft: { provider: "outlook" }, connector: null }, message: /No configured Outlook sender/, state: "failed" },
  { name: "a legacy connector for another address", setup: { draft: { from_email: "old@gmail.example" }, connector: legacyConnector(appPassword) },
    message: /Sending identity changed/, state: "failed" },
  { name: "a calendar reply without a mailbox account", setup: { draft: { draft_kind: "calendar_reply" }, connector: legacyConnector(appPassword) },
    message: /connected mailbox account/, state: "failed" },
  { name: "a calendar reply through an independent SMTP identity", setup: {
    env: { multiAccount: true, independentSmtp: true },
    draft: { draft_kind: "calendar_reply", account_id: mailbox, smtp_identity_id: "identity", smtp_profile_revision: "rev", from_email: "support@brand.example" },
    account: gmailAccount(), identity: true,
  }, message: /connected mailbox account/, state: "failed" },
  { name: "a paused mailbox account", setup: { env: { multiAccount: true }, draft: { account_id: mailbox }, account: gmailAccount({ enabled: false }) },
    message: /Enable this email account/, state: "failed" },
  { name: "a mailbox account of another provider", setup: { env: { multiAccount: true }, draft: { account_id: mailbox, provider: "outlook" }, account: gmailAccount() },
    message: /Sending identity changed/, state: "failed" },
  { name: "a read-only Outlook account", setup: {
    env: { multiAccount: true, additionalProviders: true },
    draft: { account_id: mailbox, provider: "outlook", from_email: "owner@outlook.example" },
    account: { ...outlookAccount, encrypted_credentials: JSON.stringify({ accessToken: "fixture", readOnly: true }) },
  }, message: /read-only/, state: "failed" },
  { name: "a multi-account draft with no account or identity", setup: { env: { multiAccount: true }, connector: legacyConnector(appPassword) },
    message: /original sending account/, state: "draft" },
  { name: "an independent SMTP identity while the feature is off", setup: {
    env: { multiAccount: true }, draft: { smtp_identity_id: "identity", smtp_profile_revision: "rev" }, identity: true,
  }, message: /Independent SMTP is disabled/, state: "draft" },
];

describe("outbound transport resolution", () => {
  it.each(resolutionTable)("sends $name through $transport", async ({ setup, transport, method, claim, finalize, receipt }) => {
    seed(setup);
    await expect(sendEmailDraft("alice", draftId)).resolves.toBeDefined();
    for (const [name, mock] of Object.entries(transportMocks)) {
      expect(mock().mock.calls.length, name).toBe(name === transport ? 1 : 0);
    }
    expect(rpcNames()).toContain(claim);
    expect(rpcCall("om_mark_email_send_attempt_sending")).toMatchObject({ p_send_method: method });
    expect(rpcCall(finalize)).toMatchObject({ p_provider_message_id: receipt });
    expect(rows.email_drafts[0]).toMatchObject({ state: "sent", sent_message_id: receipt });
  });

  it.each(refusalTable)("refuses $name without contacting a transport", async ({ setup, message, state }) => {
    seed(setup);
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(message);
    for (const [name, mock] of Object.entries(transportMocks)) expect(mock().mock.calls.length, name).toBe(0);
    expect(mocks.accountAdapter).not.toHaveBeenCalled();
    expect(rows.email_drafts[0].state).toBe(state);
  });
});

/** The configuration that selects each transport, for envelope checks. */
const setupFor = (transport: Transport) => resolutionTable.find(row => row.transport === transport && !/only an access token|Outlook/.test(row.name))!.setup;
const replyThread = { inReplyTo: "<question@example.net>", references: ["<root@example.net>", "<question@example.net>"] };
const accountThread = { inReplyTo: "<question@example.net>", references: ["<root@example.net>"] };

describe("outbound envelopes", () => {
  it.each<[Transport, "reply" | "forward", Row]>([
    ["legacy_smtp", "reply", { to: "customer@example.net", ...replyThread }],
    ["legacy_smtp", "forward", { to: "customer@example.net", inReplyTo: "", references: [] }],
    ["gmail_connector", "reply", { from: "owner@gmail.example", accessToken: "cached-access", to: "customer@example.net", ...replyThread }],
    ["gmail_connector", "forward", { to: "customer@example.net", inReplyTo: undefined, references: [] }],
    ["resend", "reply", { fromEmail: "owner@gmail.example", to: "customer@example.net", ...replyThread }],
    ["resend", "forward", { to: "customer@example.net", inReplyTo: "", references: [] }],
    // Mailbox accounts and independent SMTP keep the original In-Reply-To even on a forward.
    ["mail_account", "reply", { to: ["customer@example.net"], ...accountThread }],
    ["mail_account", "forward", { to: ["customer@example.net"], ...accountThread }],
    ["independent_smtp", "reply", { to: ["customer@example.net"], from: { name: "Brand Support", address: "support@brand.example" }, ...accountThread }],
    ["independent_smtp", "forward", { to: ["customer@example.net"], ...accountThread }],
  ])("%s builds the %s envelope it always has", async (transport, kind, envelope) => {
    const setup = setupFor(transport);
    seed({ ...setup, draft: { ...setup.draft, draft_kind: kind, to_emails: ["Customer <Customer@Example.net>"], cc_emails: ["cc@example.net"], bcc_emails: ["bcc@example.net"] } });
    await sendEmailDraft("alice", draftId);
    const [sent] = transportMocks[transport]().mock.calls[0] as [Row];
    expect(sent).toMatchObject({ ...envelope, cc: ["cc@example.net"], bcc: ["bcc@example.net"], subject: "Re: Hello" });
    expect(sent.text).toBe("Reviewed body");
  });

  it("sends only the sender, without Cc or Bcc, for a sender-only reply", async () => {
    seed({ ...setupFor("resend"), draft: { reply_mode: "sender_only", cc_emails: ["cc@example.net"], bcc_emails: ["bcc@example.net"] } });
    await sendEmailDraft("alice", draftId);
    expect(mocks.resend).toHaveBeenCalledWith(expect.objectContaining({ cc: [], bcc: [] }));
  });
});

describe("resolveOutboundSender", () => {
  const claimFor = (): EmailSendClaimRow => {
    const draft = rows.email_drafts[0];
    return { ...draft, draft_id: draft.id, attempt_id: "attempt", after_send: "waiting" } as unknown as EmailSendClaimRow;
  };

  it.each(resolutionTable)("picks $transport for $name", async ({ setup, transport, method }) => {
    seed(setup);
    const { sender, identity } = await resolveOutboundSender({ userId: "alice", draftId, claim: claimFor() }, createSupabaseAdmin());
    expect(sender).toMatchObject({ transport, sendMethod: method, sendsCalendarReplies: transport === "mail_account" });
    const bound = rows.email_drafts[0].account_id as string | null;
    expect(sender.accountId).toBe(transport === "mail_account" || transport === "independent_smtp" ? bound : null);
    expect(identity.from_email.toLowerCase()).toBe(String(transport === "mail_account" ? rows.email_accounts[0].email : rows.email_drafts[0].from_email).toLowerCase());
    for (const mock of Object.values(transportMocks)) expect(mock()).not.toHaveBeenCalled();
  });
});

describe("draftSendingProvider", () => {
  it.each<[Array<"gmail" | "outlook" | null | undefined>, string]>([
    [["outlook", "gmail"], "outlook"],
    [[undefined, "outlook"], "outlook"],
    [[null, undefined, "outlook"], "outlook"],
    [[undefined, null], "gmail"],
    [[], "gmail"],
  ])("takes the first provider that is set from %j, defaulting to Gmail", (candidates, expected) => {
    expect(draftSendingProvider(...candidates)).toBe(expected);
  });
});
