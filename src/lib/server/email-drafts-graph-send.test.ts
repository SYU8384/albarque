import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertEmailDraftAccountCanSend, sendEmailDraft } from "./email-drafts";
import { accountSendReceipt } from "@/lib/email-accounts";

type Row = Record<string, unknown>;
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), native: vi.fn(), send: vi.fn(), apply: vi.fn(), sync: vi.fn() }));
vi.mock("./workspace-mutation-store", () => ({ applyWorkspaceMutationAction: mocks.apply }));
vi.mock("./google-calendar", () => ({ syncAlbarqueCalendarItemToGoogle: mocks.sync }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("./secret-crypto", () => ({ decryptSecret: (s: string) => s, encryptSecret: (s: string) => s }));
vi.mock("./user-data-keys", () => ({
  encryptForUser: async (_user: string, s: string) => s, decryptForUser: async (_user: string, s: string) => s,
}));
vi.mock("./mail-adapters", async (original) => ({
  MailSendNotSent: (await original<typeof import("./mail-adapters")>()).MailSendNotSent,
  createMailAdapter: mocks.native,
}));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: async () => ({ emailDraftingPreferences: {} }) }));
vi.mock("./email-learning", () => ({ enqueueSentEmailLearning: async () => { } }));
import { MailSendNotSent } from "./mail-adapters";
import { MailAccountError } from "./mail-accounts";

const draftId = "30000000-0000-4000-8000-000000000001";
const queueId = "30000000-0000-4000-8000-000000000002";
const mailbox = "40000000-0000-4000-8000-00000000000c";
const sender = "owner@outlook.example";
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

function seed(credentials: Row = { accessToken: "fixture", scopes: "https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send" }) {
  rows = { email_send_queue: [], email_messages: [] };
  rows.email_accounts = [{
    id: mailbox, user_id: "alice", provider: "outlook", transport: "graph", status: "connected", enabled: true,
    email: sender, generation: 1, encrypted_credentials: JSON.stringify(credentials),
  }];
  rows.email_drafts = [{
    id: draftId, user_id: "alice", account_id: mailbox, provider: "outlook", from_email: sender,
    state: "draft", draft_kind: "new", to_email: "customer@example.net", subject: "Hello", suggested_reply: "Reviewed body",
    updated_at: new Date().toISOString(),
  }];
}
function adapterSend(implementation: (onPrepared: (id: string) => Promise<void>) => Promise<{ id: string; accepted: boolean }>) {
  mocks.send.mockImplementation((_message: unknown, onPrepared: (id: string) => Promise<void>) => implementation(onPrepared));
  mocks.native.mockResolvedValue({ send: mocks.send, close: async () => { } });
}
const rpcNames = () => mocks.rpc.mock.calls.map(([name]) => name);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
  vi.stubEnv("ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS", "true");
  seed();
  mocks.from.mockImplementation(fixtureTable);
  mocks.rpc.mockImplementation(rpc);
});
afterEach(() => vi.unstubAllEnvs());

describe("Outlook (Graph) send results", () => {
  it("finalizes a 202-accepted send as sent and records the draft identity before sending", async () => {
    adapterSend(async onPrepared => { await onPrepared("graph-draft"); return { id: "graph-draft", accepted: true }; });
    await expect(sendEmailDraft("alice", draftId)).resolves.toBeDefined();
    const receipt = accountSendReceipt(mailbox, "graph-draft");
    expect(rows.email_drafts[0]).toMatchObject({ state: "sent", sent_message_id: receipt });
    expect(rpcNames()).toContain("om_finalize_email_draft_send");
    expect(rpcNames()).not.toContain("om_mark_email_draft_send_unknown");
    expect(mocks.send).toHaveBeenCalledOnce();
  });

  it("fails cleanly, so a retry is safe, when Microsoft refuses the send", async () => {
    adapterSend(async onPrepared => { await onPrepared("graph-draft"); throw new MailSendNotSent(400); });
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/nothing was sent/i);
    expect(rows.email_drafts[0].state).toBe("failed");
    expect(rpcNames()).not.toContain("om_mark_email_draft_send_unknown");
    expect(rpcNames()).not.toContain("om_finalize_email_draft_send");
  });

  it("asks for a reconnect when Microsoft refuses the token", async () => {
    adapterSend(async () => { throw new MailSendNotSent(401); });
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/reconnect/i);
    expect(rows.email_drafts[0].state).toBe("failed");
  });

  it.each([
    ["a 5xx", new MailAccountError("Email provider request failed.", 503, 120000, undefined, 503)],
    ["a timeout", Object.assign(new Error("timed out"), { name: "TimeoutError" })],
  ])("keeps %s on the send request unknown until sync confirms it", async (_name, failure) => {
    adapterSend(async onPrepared => { await onPrepared("graph-draft"); throw failure; });
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/Check Sent before sending again/);
    expect(rows.email_drafts[0].state).toBe("delivery_unknown");
    expect(rpcNames()).toContain("om_mark_email_draft_send_unknown");
    // The ledger keeps the provider id that sync reconciliation confirms (confirmSent), and the
    // unknown attempt blocks a new claim in SQL, so the message cannot be sent twice.
    expect(mocks.rpc).toHaveBeenCalledWith("om_mark_email_draft_send_unknown", expect.objectContaining({ p_provider_message_id: accountSendReceipt(mailbox, "graph-draft") }));
  });

  it.each([
    ["the stored read-only choice", { accessToken: "fixture", readOnly: true }],
    ["a Mail.Read-only grant", { accessToken: "fixture", scopes: "openid email https://graph.microsoft.com/Mail.Read" }],
  ])("refuses to send from a read-only account (%s) without contacting Microsoft", async (_name, credentials) => {
    seed(credentials);
    adapterSend(async () => ({ id: "never", accepted: true }));
    await expect(assertEmailDraftAccountCanSend("alice", draftId)).rejects.toThrow(/read-only/);
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/read-only/);
    expect(mocks.native).not.toHaveBeenCalled();
    expect(rows.email_drafts[0].state).toBe("failed");
  });

  it("lets a fully authorized account through the pre-send check", async () => {
    await expect(assertEmailDraftAccountCanSend("alice", draftId)).resolves.toBeUndefined();
  });
});

describe("calendar replies (step 7d)", () => {
  const invite = "50000000-0000-4000-8000-000000000001";
  const message = "60000000-0000-4000-8000-000000000001";
  function seedReply(overrides: Row = {}) {
    rows.email_calendar_invites = [{
      id: invite, user_id: "alice", account_id: mailbox, message_id: message, ical_uid: "sync-42@example.org",
      recurrence_id: null, sequence: 5, method: "REQUEST", status: "CONFIRMED", summary: "Design review",
      starts_at: "2027-01-12T15:00:00+00:00", ends_at: "2027-01-12T16:00:00+00:00", all_day: false, rrule: null,
      location: null, organizer_email: "lead@example.org", organizer_name: "Lead", attendee_email: sender,
      attendee_name: null, partstat: "NEEDS-ACTION", ...overrides,
    }];
    rows.workspace_calendar_items = [];
    Object.assign(rows.email_drafts[0], {
      draft_kind: "calendar_reply", message_id: message, to_email: "lead@example.org", to_emails: ["lead@example.org"],
      subject: "Accepted: Design review", suggested_reply: "owner@outlook.example has accepted this invitation.",
      calendar_invite_id: invite, calendar_response: "ACCEPTED",
    });
    mocks.apply.mockResolvedValue({ appliedRefs: [{ objectType: "calendar_item", objectId: "item-1" }] });
    mocks.sync.mockResolvedValue({ status: "synced" });
  }

  it("sends the iTIP REPLY with the reply, then records the answer and adds the event", async () => {
    seedReply();
    adapterSend(async onPrepared => { await onPrepared("graph-draft"); return { id: "graph-draft", accepted: true }; });
    await expect(sendEmailDraft("alice", draftId)).resolves.toBeDefined();
    const [sent] = mocks.send.mock.calls[0] as [{ to: string[]; subject: string; icalEvent?: { method: string; content: string } }];
    expect(sent).toMatchObject({ to: ["lead@example.org"], subject: "Accepted: Design review", icalEvent: { method: "REPLY" } });
    expect(sent.icalEvent!.content).toMatch(/METHOD:REPLY/);
    expect(sent.icalEvent!.content).toMatch(/UID:sync-42@example.org/);
    expect(sent.icalEvent!.content).toMatch(/SEQUENCE:5/);
    expect(sent.icalEvent!.content).toMatch(/PARTSTAT=ACCEPTED/);
    expect(rows.email_drafts[0].state).toBe("sent");
    expect(rows.email_calendar_invites[0].partstat).toBe("ACCEPTED");
    expect(mocks.apply).toHaveBeenCalledWith("alice", { action: "apply", mutation: expect.objectContaining({
      kind: "create_calendar_item", calendarItem: expect.objectContaining({ icalUid: "sync-42@example.org", title: "Design review" }),
    }) }, expect.anything());
    expect(mocks.sync).toHaveBeenCalledWith("alice", "item-1");
    // An RSVP teaches no writing style and opens no follow-up.
    expect(rpcNames()).not.toContain("om_capture_sent_review");
    expect(rpcNames()).not.toContain("om_capture_sent_conversation");
  });

  it("sends nothing when the event was cancelled during the undo window", async () => {
    seedReply({ method: "CANCEL" });
    adapterSend(async () => ({ id: "never", accepted: true }));
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/cancelled/);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(rows.email_drafts[0].state).toBe("failed");
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("refuses an RSVP from a read-only account without contacting Microsoft", async () => {
    seed({ accessToken: "fixture", readOnly: true });
    seedReply();
    adapterSend(async () => ({ id: "never", accepted: true }));
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/read-only/);
    expect(mocks.native).not.toHaveBeenCalled();
    expect(rows.email_calendar_invites[0].partstat).toBe("NEEDS-ACTION");
  });

  it("changes nothing on the calendar when the provider leaves the outcome unknown", async () => {
    seedReply();
    adapterSend(async onPrepared => { await onPrepared("graph-draft"); throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); });
    await expect(sendEmailDraft("alice", draftId)).rejects.toThrow(/Check Sent/);
    expect(rows.email_calendar_invites[0].partstat).toBe("NEEDS-ACTION");
    expect(mocks.apply).not.toHaveBeenCalled();
  });
});
