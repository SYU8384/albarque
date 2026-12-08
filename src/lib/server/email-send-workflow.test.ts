import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendEmailDraft } from "./email-drafts";
import { EmailServiceConflictError, EmailServiceDeliveryError } from "./email-service-types";
import { OutboundSendFailure, type OutboundMessage, type OutboundReceipt, type OutboundSender } from "./outbound-sender";

/**
 * The send workflow against an in-memory sender: the second adapter behind the outbound sender seam.
 * The database fixture keeps the claim rules of the SQL functions: a draft is claimed only from draft
 * or failed, and an attempt ends succeeded, failed or unknown.
 */
type Row = Record<string, unknown>;
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), resolve: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("./user-data-keys", () => ({
  encryptForUser: async (_user: string, s: string) => s, decryptForUser: async (_user: string, s: string) => s,
}));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: async () => ({ emailDraftingPreferences: {} }) }));
vi.mock("./email-learning", () => ({ enqueueSentEmailLearning: async () => { } }));
vi.mock("./outbound-sender-resolver", async original => ({
  ...await original<typeof import("./outbound-sender-resolver")>(),
  resolveOutboundSender: mocks.resolve,
}));

const draftId = "30000000-0000-4000-8000-000000000001";
const mailbox = "40000000-0000-4000-8000-00000000000a";
let rows: Record<string, Row[]>;
let finalizeFails = false;
let markSendingFails = false;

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
    update: (patch: Row) => { writes = patch; return query; },
    single: async () => { const list = execute(); return { data: list[0] ?? null, error: list.length === 1 ? null : { message: "Expected one row" } }; },
    maybeSingle: async () => ({ data: execute()[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: execute(), error: null }).then(resolve),
  };
  return query;
}

const draft = () => rows.email_drafts[0];
const attempt = () => rows.email_send_attempts.at(-1)!;
function rpc(name: string, args: Row) {
  const ok = (data: unknown) => Promise.resolve({ data, error: null });
  const fail = (message: string) => Promise.resolve({ data: null, error: { message } });
  if (name === "om_claim_email_draft_send") {
    if (draft().state !== "draft" && draft().state !== "failed") return ok([]);
    draft().state = "sending";
    const claimed = { id: `attempt-${rows.email_send_attempts.length + 1}`, user_id: "alice", account_id: draft().account_id, status: "claimed", provider_message_id: null };
    rows.email_send_attempts.push(claimed);
    return ok([{ ...draft(), draft_id: draft().id, attempt_id: claimed.id, after_send: args.p_after_send }]);
  }
  const current = rows.email_send_attempts.find(row => row.id === args.p_attempt_id);
  if (name === "om_mark_email_send_attempt_sending") {
    if (markSendingFails || current?.status !== "claimed") return fail("attempt is no longer claimed");
    Object.assign(current, { status: "sending", send_method: args.p_send_method });
    return ok([current]);
  }
  if (name === "om_finalize_email_draft_send" || name === "om_finalize_independent_smtp_send") {
    if (finalizeFails || current?.status !== "sending") return fail("attempt is no longer sending");
    Object.assign(current, { status: "succeeded", provider_message_id: args.p_provider_message_id, completed_at: "2026-12-01T00:00:00.000Z" });
    Object.assign(draft(), { state: "sent", sent_message_id: args.p_provider_message_id });
    return ok([current]);
  }
  if (name === "om_fail_email_draft_send") {
    Object.assign(current!, { status: "failed", error_message: args.p_error_message });
    draft().state = "failed";
    return ok([current]);
  }
  if (name === "om_mark_email_draft_send_unknown") {
    Object.assign(current!, { status: "unknown", provider_message_id: args.p_provider_message_id, error_message: args.p_error_message });
    draft().state = "delivery_unknown";
    return ok([current]);
  }
  return ok(null);
}

type Outcome =
  | { accept: string; submission?: Record<string, unknown> }
  | { notSent: unknown; userError?: Error }
  | { unknown: unknown; userError: Error }
  | { breakContract: Error };

/** Follows the sender contract and records what it was asked to send. */
function memorySender(script: { outcome: Outcome; prepare?: string }, patch: Partial<OutboundSender> = {}) {
  const transmitted: Array<{ message: OutboundMessage; attemptStatus: unknown }> = [];
  const sender: OutboundSender & { transmitted: typeof transmitted } = {
    transport: "resend", sendMethod: "resend", accountId: null, sendsCalendarReplies: false, ...patch, transmitted,
    async send(message, hooks): Promise<OutboundReceipt> {
      try {
        await hooks.beforeContact();
      } catch (error) {
        throw OutboundSendFailure.notSent(error);
      }
      transmitted.push({ message, attemptStatus: attempt().status });
      if (script.prepare) {
        try {
          await hooks.onPrepared?.(script.prepare);
        } catch (error) {
          throw OutboundSendFailure.notSent(error);
        }
      }
      const { outcome } = script;
      if ("accept" in outcome) return { providerMessageId: outcome.accept, ...(outcome.submission ? { submission: outcome.submission } : {}) };
      if ("notSent" in outcome) throw OutboundSendFailure.notSent(outcome.notSent, outcome.userError);
      if ("unknown" in outcome) throw OutboundSendFailure.unknown(outcome.unknown, outcome.userError, script.prepare);
      throw outcome.breakContract;
    },
  };
  mocks.resolve.mockResolvedValue({ sender, identity: { provider: "gmail", from_email: "owner@gmail.example" } });
  return sender;
}

const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name).map(([, args]) => args as Row);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
  finalizeFails = false;
  markSendingFails = false;
  rows = {
    email_drafts: [{
      id: draftId, user_id: "alice", provider: "gmail", from_email: "owner@gmail.example", state: "draft", draft_kind: "reply",
      to_email: "customer@example.net", to_emails: ["customer@example.net"], cc_emails: ["cc@example.net"], bcc_emails: [], reply_mode: "reply_all",
      subject: "Re: Hours", suggested_reply: "Thursday works.", original_message_id: "<question@example.net>",
      original_references_header: ["<root@example.net>"], account_id: null, smtp_identity_id: null, message_id: null,
    }],
    email_send_attempts: [],
    email_draft_attachments: [],
  };
  mocks.from.mockImplementation(fixtureTable);
  mocks.rpc.mockImplementation(rpc);
});
afterEach(() => vi.unstubAllEnvs());

describe("send workflow", () => {
  it("marks the attempt sending before contact, then finalizes it with the sender's receipt", async () => {
    const sender = memorySender({ outcome: { accept: "provider-1" } });
    const result = await sendEmailDraft("alice", draftId);
    expect(result.sentAt).toBe("2026-12-01T00:00:00.000Z");
    expect(sender.transmitted).toHaveLength(1);
    expect(sender.transmitted[0].attemptStatus).toBe("sending");
    expect(sender.transmitted[0].message).toMatchObject({
      kind: "reply", to: ["customer@example.net"], cc: ["cc@example.net"], bcc: [], subject: "Re: Hours",
      text: "Thursday works.", highPriority: false, attachments: [],
      original: { messageId: "<question@example.net>", references: ["<root@example.net>"] },
    });
    expect(sender.transmitted[0].message.html).toContain("Thursday works.");
    expect(rpcCalls("om_mark_email_send_attempt_sending")).toEqual([{ p_attempt_id: "attempt-1", p_send_method: "resend" }]);
    expect(rpcCalls("om_finalize_email_draft_send")).toEqual([{ p_attempt_id: "attempt-1", p_provider_message_id: "provider-1", p_send_method: "resend" }]);
    expect(attempt()).toMatchObject({ status: "succeeded", provider_message_id: "provider-1" });
    expect(draft()).toMatchObject({ state: "sent", sent_message_id: "provider-1" });
    expect(rpcCalls("om_capture_sent_review")).toHaveLength(1);
  });

  it("fails the attempt when nothing was sent, so the same draft can be sent again", async () => {
    const refused = new EmailServiceDeliveryError("Outlook did not accept this message, so nothing was sent. Try again.", true);
    memorySender({ outcome: { notSent: new Error("HTTP 400 from provider"), userError: refused } });
    await expect(sendEmailDraft("alice", draftId)).rejects.toBe(refused);
    expect(attempt()).toMatchObject({ status: "failed", error_message: "HTTP 400 from provider" });
    expect(draft().state).toBe("failed");
    expect(rpcCalls("om_mark_email_draft_send_unknown")).toHaveLength(0);

    const retry = memorySender({ outcome: { accept: "provider-2" } });
    await sendEmailDraft("alice", draftId);
    expect(retry.transmitted).toHaveLength(1);
    expect(rows.email_send_attempts.map(row => row.status)).toEqual(["failed", "succeeded"]);
    expect(draft()).toMatchObject({ state: "sent", sent_message_id: "provider-2" });
  });

  it("keeps an ambiguous send unknown with the receipt the provider may hold, and never sends it again", async () => {
    rows.email_drafts[0].account_id = mailbox;
    const receipt = `account:${mailbox}:graph-draft`;
    const unconfirmed = new EmailServiceDeliveryError("Delivery could not be confirmed. Check Sent before sending again.", false);
    const sender = memorySender({ prepare: receipt, outcome: { unknown: new Error("timed out"), userError: unconfirmed } }, { accountId: mailbox, transport: "mail_account", sendMethod: "smtp" });
    await expect(sendEmailDraft("alice", draftId)).rejects.toBe(unconfirmed);
    expect(rpcCalls("om_mark_email_draft_send_unknown")).toEqual([expect.objectContaining({ p_provider_message_id: receipt, p_send_method: "smtp", p_error_message: "timed out" })]);
    expect(attempt()).toMatchObject({ status: "unknown", provider_message_id: receipt });
    expect(rpcCalls("om_fail_email_draft_send")).toHaveLength(0);

    await expect(sendEmailDraft("alice", draftId)).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(sender.transmitted).toHaveLength(1);
  });

  it("records the prepared receipt on the attempt before the provider is asked to send", async () => {
    rows.email_drafts[0].account_id = mailbox;
    const receipt = `account:${mailbox}:graph-draft`;
    let recordedBeforeSend: unknown;
    const sender = memorySender({ prepare: receipt, outcome: { accept: receipt } }, { accountId: mailbox, transport: "mail_account", sendMethod: "smtp" });
    const send = sender.send.bind(sender);
    sender.send = async (message, hooks) => send(message, {
      ...hooks,
      onPrepared: async id => { await hooks.onPrepared!(id); recordedBeforeSend = attempt().provider_message_id; },
    });
    await sendEmailDraft("alice", draftId);
    expect(recordedBeforeSend).toBe(receipt);
    expect(draft()).toMatchObject({ state: "sent", sent_message_id: receipt });
  });

  it("cancels the send when the prepared receipt cannot be recorded", async () => {
    rows.email_drafts[0].account_id = mailbox;
    rows.email_send_attempts = [];
    const sender = memorySender({ prepare: "account:x:y", outcome: { accept: "never" } }, { accountId: mailbox, transport: "mail_account", sendMethod: "smtp" });
    mocks.from.mockImplementation((table: string) => table === "email_send_attempts"
      ? { update: () => ({ eq: () => ({ eq: () => ({ eq: async () => ({ error: { message: "row moved" } }) }) }) }) }
      : fixtureTable(table));
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow("Unable to record provider draft identity.");
    expect(sender.transmitted).toHaveLength(1);
    expect(draft().state).toBe("failed");
    expect(rpcCalls("om_finalize_email_draft_send")).toHaveLength(0);
  });

  it("tells the user not to resend when the attempt is lost after the provider accepted the message", async () => {
    const sender = memorySender({ outcome: { accept: "provider-1" } });
    finalizeFails = true;
    const failure = await sendEmailDraft("alice", draftId).catch(error => error);
    expect(failure).toBeInstanceOf(EmailServiceDeliveryError);
    expect(failure).toMatchObject({ retryable: false, message: expect.stringContaining("Do not resend") });
    expect(rpcCalls("om_mark_email_draft_send_unknown")).toEqual([expect.objectContaining({ p_provider_message_id: "provider-1", p_error_message: "attempt is no longer sending" })]);
    expect(draft().state).toBe("delivery_unknown");

    finalizeFails = false;
    await expect(sendEmailDraft("alice", draftId)).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(sender.transmitted).toHaveLength(1);
  });

  it("contacts no provider when the claim is lost before the attempt is marked sending", async () => {
    const sender = memorySender({ outcome: { accept: "never" } });
    markSendingFails = true;
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow("attempt is no longer claimed");
    expect(sender.transmitted).toHaveLength(0);
    expect(attempt().status).toBe("failed");
    expect(rpcCalls("om_finalize_email_draft_send")).toHaveLength(0);
  });

  it("lets only one of two concurrent sends reach the sender", async () => {
    const sender = memorySender({ outcome: { accept: "provider-1" } });
    const results = await Promise.allSettled([sendEmailDraft("alice", draftId), sendEmailDraft("alice", draftId)]);
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: expect.any(EmailServiceConflictError) });
    expect(sender.transmitted).toHaveLength(1);
  });

  it("treats an error outside the sender contract as possibly sent", async () => {
    memorySender({ outcome: { breakContract: new Error("socket closed") } });
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow("Delivery could not be confirmed");
    expect(attempt()).toMatchObject({ status: "unknown", provider_message_id: "" });
  });

  it("stores an independent SMTP submission with its receipt instead of capturing a sent review", async () => {
    const submission = { messageId: "<id@relay.example>", to: ["customer@example.net"] };
    memorySender({ outcome: { accept: "<id@relay.example>", submission } }, { transport: "independent_smtp", sendMethod: "smtp" });
    await sendEmailDraft("alice", draftId);
    expect(rpcCalls("om_finalize_independent_smtp_send")).toEqual([{
      p_user_id: "alice", p_attempt_id: "attempt-1", p_provider_message_id: "<id@relay.example>", p_snapshot: submission,
    }]);
    expect(rpcCalls("om_finalize_email_draft_send")).toHaveLength(0);
    expect(rpcCalls("om_capture_sent_review")).toHaveLength(0);
  });

  it("records a refused sending identity against the claim and shows the user its own message", async () => {
    const shown = new EmailServiceConflictError("Sending identity changed. Review the draft.");
    mocks.resolve.mockRejectedValue(OutboundSendFailure.notSent(new Error("Account identity mismatch."), shown));
    await expect(sendEmailDraft("alice", draftId)).rejects.toBe(shown);
    expect(attempt()).toMatchObject({ status: "failed", error_message: "Account identity mismatch." });
  });

  it("refuses a calendar reply before contact when the sender cannot carry one", async () => {
    rows.email_drafts[0].draft_kind = "calendar_reply";
    const sender = memorySender({ outcome: { accept: "never" } });
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow("connected mailbox account");
    expect(sender.transmitted).toHaveLength(0);
    expect(draft().state).toBe("failed");
  });
});
