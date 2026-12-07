import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStandaloneEmailDraft, savePendingEmailDraftFromForward, savePendingEmailDraftFromManual, sendEmailDraft, updateEmailDraft } from "./email-drafts";
import { enqueueEmailSend, processQueuedEmailSend } from "./email-send-queue";
import { accountSendReceipt } from "@/lib/email-accounts";

type Row = Record<string, unknown>;
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), smtp: vi.fn(), send: vi.fn(), native: vi.fn(), close: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("./secret-crypto", () => ({ decryptSecret: (s: string) => s }));
vi.mock("./user-data-keys", () => ({
  encryptForUser: async (_user: string, s: string) => s, decryptForUser: async (_user: string, s: string) => s,
}));
vi.mock("./mail-adapters", () => ({ smtpClient: mocks.smtp, createMailAdapter: mocks.native }));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: async () => ({ emailDraftingPreferences: { signatureName: "Personal Gmail Signature" } }) }));
vi.mock("./email-learning", () => ({ enqueueSentEmailLearning: async () => { } }));

const draftId = "30000000-0000-4000-8000-000000000001";
const queueId = "30000000-0000-4000-8000-000000000002";
const mailboxA = "40000000-0000-4000-8000-00000000000a";
const mailboxB = "40000000-0000-4000-8000-00000000000b";
const sender = "support@brand.example";
const receivedId = "<submission@brand.example>";
let rows: Record<string, Row[]>;
function fixtureTable(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  let writes: Row | undefined;
  let pendingInsert: Row | undefined;
  const execute = () => {
    const source = rows[table] ?? [];
    if (pendingInsert) {
      pendingInsert.id ??= draftId;
      source.push(pendingInsert);
      return [pendingInsert];
    }
    const matches = source.filter(row => filters.every(filter => filter(row)));
    if (writes) for (const row of matches) Object.assign(row, writes);
    return matches;
  };
  const query = {
    select: () => query, order: () => query, limit: () => query,
    eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return query; },
    in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return query; },
    insert: (record: Row) => { pendingInsert = { ...record }; return query; },
    update: (patch: Row) => { writes = patch; return query; },
    single: async () => { const list = execute(); return { data: list[0] ?? null, error: list.length === 1 ? null : { message: "Expected one row" } }; },
    maybeSingle: async () => ({ data: execute()[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: execute(), error: null }).then(resolve),
  };
  return query;
}
function rpc(name: string, args: Row) {
  const draft = rows.email_drafts[0];
  const queue = rows.email_send_queue[0];
  const ok = (data: unknown) => Promise.resolve({ data, error: null });
  if (name === "om_claim_mail_account") return ok(rows.email_accounts.filter(row => row.id === args.p_account_id && row.user_id === args.p_user_id));
  if (name === "om_enqueue_email_send") {
    const row = {
      id: queueId, user_id: args.p_user_id, draft_id: args.p_draft_id, expected_updated_at: args.p_expected,
      state: "pending", send_at: args.p_send_at, after_send: "waiting"
    };
    rows.email_send_queue.push(row); return ok([row]);
  }
  if (name === "om_claim_queued_email_send") {
    if (queue.state !== "pending") return ok([]);
    queue.state = "claimed"; return ok([queue]);
  }
  if (["om_claim_email_draft_send","om_approval_claim_send","om_claim_independent_smtp_send"].includes(name)) {
    if (args.p_expected && args.p_expected !== draft.updated_at) return ok([]);
    draft.state = "sending";
    return ok([{ ...draft, draft_id: draft.id, attempt_id: "attempt", after_send: "waiting" }]);
  }
  if (name === "om_mark_email_draft_send_unknown") draft.state = "delivery_unknown";
  if (name === "om_fail_email_draft_send") draft.state = "failed";
  if (name === "om_finalize_email_draft_send" || name === "om_finalize_independent_smtp_send") { draft.state = "sent"; draft.sent_message_id = args.p_provider_message_id; }
  return ok([{ id: "attempt", draft_id: draft.id, user_id: draft.user_id, completed_at: new Date().toISOString() }]);
}
function startDraft(identity = "identity-a", user = "alice", mailbox = mailboxA) {
  return createStandaloneEmailDraft({
    userId: user, clientDraftId: draftId, accountId: mailbox, smtpIdentityId: identity,
    fromEmail: sender, toEmails: ["customer@example.net"], ccEmails: ["cc@example.net"], bccEmails: ["bcc@example.net"],
    subject: "Ticket reply", body: "Your issue is resolved."
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ALBARQUE_INDEPENDENT_SMTP", "true");
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
  vi.stubEnv("ALBARQUE_SAFE_SEND_ENABLED", "true");
  rows = { email_accounts: [], email_sending_identities: [], email_smtp_profiles: [], email_drafts: [], email_send_queue: [] };
  for (const [suffix, user] of [["a", "alice"], ["b", "bob"]]) {
    rows.email_accounts.push({
      id: suffix === "a" ? mailboxA : mailboxB, user_id: user, provider: "gmail", transport: "gmail_api", status: "connected", enabled: true,
      email: user + "@gmail.com", encrypted_credentials: '{"accessToken":"fixture"}'
    });
    rows.email_sending_identities.push({
      id: "identity-" + suffix, user_id: user, account_id: suffix === "a" ? mailboxA : mailboxB, profile_id: "relay-" + suffix, email: sender,
      display_name: "Brand Support", signature: "Brand team", enabled: true, ownership_verified_at: "2026-01-01", accepted_revision: "rev-" + suffix
    });
    rows.email_smtp_profiles.push({
      id: "relay-" + suffix, user_id: user, revision: "rev-" + suffix, enabled: true, verified_at: "2026-01-01", port: 465,
      hostname: "relay-" + suffix + ".example", encrypted_credentials: JSON.stringify({ username: user, password: "fixture-" + suffix })
    });
  }
  rows.email_messages = [{
    id: "source-message", user_id: "alice", account_id: mailboxA, provider: "gmail", direction: "incoming",
    sender: "Customer <customer@example.net>", to_emails: [sender],
    subject: "Ticket reply", received_at: "2026-11-30T00:00:00Z", raw_body: "Original message",
  }];
  mocks.from.mockImplementation(fixtureTable);
  mocks.rpc.mockImplementation(rpc);
  mocks.smtp.mockResolvedValue({ sendMail: mocks.send, close: mocks.close });
  mocks.send.mockResolvedValue({ accepted: ["customer@example.net"], messageId: receivedId });
});
afterEach(() => vi.unstubAllEnvs());

describe("independent SMTP draft and submission", () => {
  it("saves the transport revision, submits with the selected provider, and records the SMTP receipt", async () => {
    const saved = await startDraft();
    expect(saved.smtpIdentityId).toBe("identity-a");
    expect(rows.email_drafts[0]).toMatchObject({ user_id: "alice", account_id: mailboxA, smtp_identity_id: "identity-a", smtp_profile_revision: "rev-a" });
    await sendEmailDraft("alice", draftId);
    expect(mocks.smtp).toHaveBeenCalledWith(expect.objectContaining({ smtpHost: "relay-a.example", username: "alice" }));
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      from: { name: "Brand Support", address: sender }, replyTo: undefined,
      to: ["customer@example.net"], cc: ["cc@example.net"], bcc: ["bcc@example.net"]
    }));
    expect(mocks.rpc).toHaveBeenCalledWith("om_finalize_independent_smtp_send", {
      p_user_id: "alice", p_attempt_id: "attempt", p_provider_message_id: accountSendReceipt(mailboxA, receivedId),
      p_snapshot: expect.objectContaining({
        messageId: receivedId, from: { name: "Brand Support", address: sender },
        to: ["customer@example.net"], cc: ["cc@example.net"], bcc: ["bcc@example.net"],
      }),
    });
    expect(mocks.send.mock.calls[0][0].text).toContain("Brand team");
    expect(mocks.send.mock.calls[0][0].text).not.toContain("Personal Gmail Signature");
    expect(rows.email_drafts[0]).toMatchObject({ state: "sent", sent_message_id: accountSendReceipt(mailboxA, receivedId) });
    expect(mocks.native).not.toHaveBeenCalled();
  });
  it.each([
    ["reply", (input: Parameters<typeof savePendingEmailDraftFromManual>[0]) => savePendingEmailDraftFromManual(input)],
    ["forward", (input: Parameters<typeof savePendingEmailDraftFromManual>[0]) => savePendingEmailDraftFromForward({ ...input, note: input.suggestedReply })],
  ] as const)("pins the SMTP sender when saving a %s", async (kind, save) => {
    const input = {
      userId: "alice", messageId: "source-message", toEmails: ["customer@example.net"],
      fromEmail: sender, smtpIdentityId: "identity-a", suggestedReply: "Your issue is resolved.",
    };
    await save(input);
    expect(rows.email_drafts[0]).toMatchObject({
      draft_kind: kind, from_email: sender, smtp_identity_id: "identity-a", smtp_profile_revision: "rev-a",
      compose_signature: { signatureName: "Brand team" },
    });
    rows.email_smtp_profiles[0].revision = "rev-new";
    rows.email_sending_identities[0].accepted_revision = "rev-new";
    await expect(save(input)).rejects.toThrow("The existing draft is bound to another transport");
    expect(rows.email_drafts[0].smtp_profile_revision).toBe("rev-a");
  });

  it("preserves the reply chain and uses only the configured Reply-To", async () => {
    rows.email_sending_identities[0].reply_to = "help@brand.example";
    await startDraft();
    Object.assign(rows.email_drafts[0], {
      draft_kind: "reply", subject: "Re: Ticket reply",
      original_message_id: "<question@customer.example>", original_references_header: ["<root@customer.example>"],
    });
    await sendEmailDraft("alice", draftId);
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      subject: "Re: Ticket reply", replyTo: "help@brand.example",
      inReplyTo: "<question@customer.example>", references: ["<root@customer.example>"],
    }));
  });
  it("submits from a standalone identity without reading a personal account", async () => {
    rows.email_sending_identities[0].account_id = null;
    rows.email_accounts = [];
    const draft = await startDraft("identity-a", "alice", "");
    expect(draft.accountId).toBeUndefined();
    expect(draft.smtpIdentityId).toBe("identity-a");
    await sendEmailDraft("alice", draftId);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(rows.email_drafts[0].sent_message_id).toBe(receivedId);
    expect(mocks.native).not.toHaveBeenCalled();
  });
  it("rejects another owner's identity and a mismatched receiving mailbox for the same address", async () => {
    await expect(startDraft("identity-b", "alice", mailboxA)).rejects.toThrow();
    await expect(startDraft("identity-a", "alice", mailboxB)).rejects.toThrow();
    expect(rows.email_drafts).toHaveLength(0);
    expect(mocks.smtp).not.toHaveBeenCalled();
    await startDraft("identity-b", "bob", mailboxB);
    await sendEmailDraft("bob", draftId);
    expect(mocks.smtp).toHaveBeenCalledWith(expect.objectContaining({ smtpHost: "relay-b.example", username: "bob" }));
  });
  it("refuses to convert an existing Gmail draft when its alias is migrated", async () => {
    rows.email_drafts.push({
      id: draftId, user_id: "alice", account_id: mailboxA, provider: "gmail", from_email: sender,
      state: "draft", draft_kind: "new", smtp_identity_id: null, smtp_profile_revision: null
    });
    await expect(updateEmailDraft("alice", draftId, { fromEmail: sender, smtpIdentityId: "identity-a" })).rejects.toThrow(/transport|identity/i);
    expect(rows.email_drafts[0]).toMatchObject({ smtp_identity_id: null, smtp_profile_revision: null });
  });
  it("submits a scheduled legacy Gmail alias via its original account after SMTP conversion", async () => {
    rows.email_drafts.push({
      id: draftId, user_id: "alice", account_id: mailboxA, provider: "gmail", from_email: sender,
      state: "draft", draft_kind: "new", to_email: "customer@example.net", subject: "Existing reviewed draft", suggested_reply: "Reviewed body",
      updated_at: new Date().toISOString()
    });
    const nativeSend = vi.fn().mockResolvedValue({ id: "gmail-native-message-id", accepted: true });
    mocks.native.mockResolvedValue({ send: nativeSend, close: async () => { } });
    await enqueueEmailSend("alice", draftId, { scheduledAt: new Date(Date.now() + 600000).toISOString(), expectedUpdatedAt: String(rows.email_drafts[0].updated_at) });
    await processQueuedEmailSend(queueId);
    expect(rows.email_send_queue[0].state).toBe("completed");
    expect(mocks.native).toHaveBeenCalledWith(expect.objectContaining({ user_id: "alice", id: mailboxA }), sender);
    expect(nativeSend).toHaveBeenCalledOnce();
    expect(mocks.smtp).not.toHaveBeenCalled();
  });
  it.each(["ALBARQUE_INDEPENDENT_SMTP", "ALBARQUE_MULTI_ACCOUNT_EMAIL"])("blocks a saved SMTP reply when %s is disabled", async flag => {
    await startDraft();
    rows.email_drafts[0].draft_kind = "reply";
    vi.stubEnv(flag, "false");
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.native).not.toHaveBeenCalled();
  });
  it("rechecks the reviewed binding when a scheduled send is claimed", async () => {
    const draft = await startDraft();
    await enqueueEmailSend("alice", draftId, { scheduledAt: new Date(Date.now() + 600000).toISOString(), expectedUpdatedAt: draft.updatedAt });
    rows.email_smtp_profiles[0].revision = "replacement";
    await processQueuedEmailSend(queueId);
    expect(rows.email_send_queue[0].state).toBe("failed");
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.native).not.toHaveBeenCalled();
  });
  it("records a definite authentication rejection without exposing SMTP details or attempting Gmail delivery", async () => {
    await startDraft();
    mocks.send.mockRejectedValueOnce(Object.assign(new Error("fixture-a EAUTH debug payload"), { code: "EAUTH" }));
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/authentication failed/i);
    expect(rows.email_drafts[0].state).toBe("failed");
    expect(mocks.native).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain("fixture-a");
    expect(mocks.rpc).not.toHaveBeenCalledWith("om_mark_email_draft_send_unknown", expect.anything());
  });
  it("keeps an ambiguous SMTP submission unknown and skips it on the next worker claim", async () => {
    const draft = await startDraft();
    mocks.send.mockRejectedValueOnce(new Error("Connection closed after DATA"));
    await enqueueEmailSend("alice", draftId, { scheduledAt: new Date(Date.now() + 600000).toISOString(), expectedUpdatedAt: draft.updatedAt });
    await processQueuedEmailSend(queueId);
    expect(rows.email_send_queue[0].state).toBe("unknown");
    expect(rows.email_drafts[0].state).toBe("delivery_unknown");
    await processQueuedEmailSend(queueId);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.native).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith("om_claim_independent_smtp_send", expect.objectContaining({ p_expected: draft.updatedAt }));
  });
});
