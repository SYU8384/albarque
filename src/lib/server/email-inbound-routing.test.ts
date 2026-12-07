import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inserted: undefined as Record<string, unknown> | undefined,
  enqueued: vi.fn(),
  ownAccounts: [] as Array<{ email: string }>,
  invites: vi.fn(async () => 0),
  settle: vi.fn(async (input: { classify?: (context: unknown) => Promise<unknown> }) => {
    const candidate = await input.classify?.({});
    return { message: { id: "msg-1" }, settledBy: candidate ? "classification" : "unchanged" };
  }),
}));
vi.mock("./email-calendar-invites", () => ({ persistEmailCalendarInvites: mocks.invites }));

vi.mock("./email-connectors", () => ({
  findRouteByKey: async () => ({ user_id: "owner", route_key: "route", verification_token: null }),
  getFirstConfiguredConnector: vi.fn(),
}));
vi.mock("./email-conversation-lifecycle", () => ({ admitConversationEvent: vi.fn() }));
// Precedence on arrival is exercised against the database in email-triage-settlement.integration.test.ts.
vi.mock("./email-triage-settlement", async (importOriginal) => ({
  ...await importOriginal<typeof import("./email-triage-settlement")>(),
  settleEmailTriage: mocks.settle,
}));
vi.mock("./email-triage", () => ({ enqueueEmailTriageJob: mocks.enqueued }));
vi.mock("./email-triage-label-store", () => ({
  ensureDefaultEmailLabels: vi.fn(),
  getEmailLabelIdsForSlugs: vi.fn().mockResolvedValue([]),
  hydrateEmailLabelsForMessages: vi.fn().mockResolvedValue(new Map()),
  listEmailLabels: vi.fn().mockResolvedValue([]),
}));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        gt: () => chain,
        is: () => chain,
        not: () => chain,
        maybeSingle: async () => ({ data: table === "email_accounts" ? { id: "acct-ruri" } : null, error: null }),
        insert: (payload: Record<string, unknown>) => {
          if (table === "email_messages") mocks.inserted = payload;
          return chain;
        },
        upsert: async () => ({ error: null }),
        update: () => chain,
        single: async () => ({
          data: table === "email_messages" ? { id: "msg-1", user_id: "owner", ...mocks.inserted } : null,
          error: null,
        }),
        then: (resolve: (value: unknown) => void) =>
          resolve({ data: table === "email_accounts" ? mocks.ownAccounts : [], error: null }),
      };
      return chain;
    },
  }),
}));

import { routeInboundEmail } from "./email-inbound-routing";
import { smtpSenderCheckText } from "./smtp-sender-check-triage";

describe("routeInboundEmail cross-account own-sent copies", () => {
  it("retains forwarding recipient hints independently of visible recipients", async () => {
    vi.stubEnv("ALBARQUE_INDEPENDENT_SMTP", "true");
    const to = ["owner@gmail.com"];
    await routeInboundEmail({
      routeKey: "route", resendEmailId: "forwarded-to-support", from: "customer@example.org",
      to, cc: [], bcc: [], originalRecipientHints: ["support@example.org"],
      subject: "Support request", text: "Please help.",
      messageId: "<support-request@example.org>", references: [], attachments: [],
      receivedAt: "2026-11-30T03:00:00Z", direction: "incoming",
    }, {account:{id:"acct-ruri", userId:"owner", provider:"gmail", generation:1, leaseId:"lease"}});
    expect(mocks.inserted).toMatchObject({
      account_id: "acct-ruri", recipients: to, original_recipient_hints: ["support@example.org"],
    });
  });
  beforeEach(() => {
    mocks.inserted = undefined;
    mocks.enqueued.mockReset();
    mocks.enqueued.mockResolvedValue({ enqueued: true, duplicate: false });
    mocks.ownAccounts = [
      { email: "linwen@ruri.hollin.jp" },
      { email: "linwen@gmail.com" },
    ];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each(["incoming", "outgoing"] as const)("stores a confirmed SMTP check for manual review with %s provider direction", async direction => {
    const key = "fixture-only";
    const sender = "support@example.org";
    vi.stubEnv("ALBARQUE_INDEPENDENT_SMTP", "true");
    vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", key);
    await routeInboundEmail({
      routeKey: "route", resendEmailId: "smtp-check", from: sender, to: [sender], cc: [], bcc: [],
      subject: "Albarque SMTP sender check", text: smtpSenderCheckText("owner", sender, key),
      messageId: "<check@example.org>", references: [], attachments: [], receivedAt: "2026-12-03T08:00:00Z", direction,
    });
    expect(mocks.inserted).toMatchObject({
      triage_queue: "review", triage_priority: "medium", triage_disposition: "inbox", triage_source: "system",
    });
    expect(mocks.enqueued).not.toHaveBeenCalled();
  });

  it.each(["legacy", "evidence"])("routes a sign-in link to For Review at ingest in %s mode", async (mode) => {
    vi.stubEnv("ALBARQUE_INBOX_TRIAGE_MODE", mode);
    const result = await routeInboundEmail({
      routeKey: "route",
      resendEmailId: "sign-in-link",
      from: "no-reply@research.example",
      subject: "Sign in to Research Center requested at 2026 November 29 15:28 UTC",
      text: "We received a request to sign in to Research Center using this email address. Click this link to sign in. If you did not request it, you can ignore this email.",
      to: ["owner@example.com"],
      cc: [],
      bcc: [],
      messageId: "<sign-in@example.com>",
      references: [],
      receivedAt: "2026-11-29T15:28:00Z",
      attachments: [],
      direction: "incoming",
    });

    expect(result.routed).toBe(true);
    expect(mocks.inserted).toMatchObject({
      triage_queue: "review",
      triage_priority: "medium",
      triage_disposition: "inbox",
      llm_called: false,
      triage_decision_evidence: { skippedLlm: true, evidence: ["recipient_scoped_sign_in_link"] },
    });
    // The deterministic placement is settled under the rules rather than written past them.
    const classify = mocks.settle.mock.calls.at(-1)?.[0].classify;
    await expect(classify?.({})).resolves.toMatchObject({
      actor: "fallback",
      patch: { queue: "review", priority: "medium", disposition: "inbox" },
      copy: { llmCalled: false, evidence: { skippedLlm: true, evidence: ["recipient_scoped_sign_in_link"] } },
    });
    expect(mocks.enqueued).not.toHaveBeenCalled();
  });

  it.each([
    ["Albarque Support <support@albarque.com>", "[Albarque support verification]", "excluded"],
    ["Albarque <manager@albarque.com>", "[Albarque support]", "excluded"],
    ["Unrelated Sender <sender@example.com>", "[Albarque support verification]", "routed"],
    ["Albarque Support <support@albarque.com>", "[Albarque support]", "routed"]
  ])("only excludes verification forwards in the Albarque support format (%s %s)", async (from, prefix, expected) => {
    const originalFrom = expected === "routed" ? "customer@example.com" : "noreply@example.com";
    const result = await routeInboundEmail({
      routeKey: "route",
      resendEmailId: "support-forward",
      from,
      to: ["owner@gmail.com"],
      cc: [],
      bcc: [],
      subject: prefix + " Verify your email address",
      text: [
        "Forwarded support contact message received by Albarque.",
        "From: " + originalFrom,
        "To: Albarque Support <support@albarque.com>",
        "Subject: Verify your email address",
        "",
        "Verify this email is yours.",
        "123456"
      ].join("\r\n"),
      messageId: "<support-forward@example.com>",
      references: [],
      receivedAt: "2026-11-29T06:59:54Z",
      attachments: [],
      direction: "incoming"
    });

    if (expected === "excluded") {
      expect(result).toEqual({ routed: false, excluded: "support_verification" });
      expect(mocks.inserted).toBeUndefined();
      expect(mocks.enqueued).not.toHaveBeenCalled();
    } else {
      expect(result.routed).toBe(true);
      expect(mocks.inserted).toBeDefined();
    }
  });

  it("settles cross-account own-sent copies to fyi/low at ingest without enqueueing LLM triage", async () => {
    const result = await routeInboundEmail({
      routeKey: "route",
      resendEmailId: "msg-echo",
      from: "Wen LIN <linwen@ruri.hollin.jp>",
      to: ["Wen Lin <linwen@gmail.com>", "ssk <ssk@list.hollin.jp>"],
      cc: [],
      bcc: [],
      subject: "Re: 【政経TA】１1月分勤務入力について",
      text: "提出いたしました。ご確認のほどよろしくお願いいたします。",
      messageId: "<echo@example.com>",
      references: [],
      receivedAt: "2026-11-27T04:56:08Z",
      attachments: [],
      direction: "incoming",
    });

    expect(result).toEqual({ routed: true, duplicate: false });
    expect(mocks.enqueued).not.toHaveBeenCalled();
    expect(mocks.inserted).toMatchObject({
      triage_queue: "fyi",
      triage_priority: "low",
      triage_disposition: "inbox",
      classifier_source: "policy_guard",
      llm_called: false,
    });
    expect(mocks.inserted?.triage_decision_evidence).toMatchObject({
      skippedLlm: true,
      skipReason: "cross_account_own_sent_copy",
      needsLlmConfirmation: false,
    });
  });

  it("still enqueues triage for self-only notes sent exclusively to own addresses", async () => {
    await routeInboundEmail({
      routeKey: "route",
      resendEmailId: "msg-self",
      from: "Wen LIN <linwen@ruri.hollin.jp>",
      to: ["Wen Lin <linwen@gmail.com>"],
      cc: [],
      bcc: [],
      subject: "Note to self",
      text: "Please submit the form by Friday.",
      messageId: "<self@example.com>",
      references: [],
      receivedAt: "2026-11-27T04:56:08Z",
      attachments: [],
      direction: "incoming",
    });

    expect(mocks.enqueued).toHaveBeenCalledTimes(1);
    expect(mocks.inserted?.triage_queue).not.toBe("fyi");
  });
});

describe("routeInboundEmail provider read state", () => {
  beforeEach(() => { mocks.inserted = undefined; });
  it.each([
    [true, "2026-12-01T03:00:00Z"],
    [false, undefined],
    [undefined, undefined],
  ] as const)("stores providerRead=%s with opened_at %s", async (providerRead, openedAt) => {
    await routeInboundEmail({
      routeKey: "route", resendEmailId: `read-${providerRead}`, from: "customer@example.org",
      to: ["owner@example.org"], cc: [], bcc: [], subject: "Read elsewhere", text: "Already seen.",
      messageId: `<read-${providerRead}@example.org>`, references: [], attachments: [],
      receivedAt: "2026-12-01T03:00:00Z", direction: "incoming",
      ...(providerRead === undefined ? {} : { providerRead }),
    }, {account:{id:"acct-ruri", userId:"owner", provider:"gmail", generation:1, leaseId:"lease"}});
    expect(mocks.inserted).toBeDefined();
    expect(mocks.inserted?.opened_at).toBe(openedAt);
  });
});

describe("routeInboundEmail calendar invites", () => {
  beforeEach(() => { mocks.inserted = undefined; mocks.invites.mockClear(); });
  it("stores the invite for the new message with its mailbox and calendar bytes", async () => {
    const bytes = new Map([["ics", Buffer.from("BEGIN:VCALENDAR")]]);
    const attachments = [{ id: "ics", filename: "invite.ics", contentType: "text/calendar", calendarMethod: "REQUEST" }];
    await routeInboundEmail({
      routeKey: "route", resendEmailId: "invite-1", from: "dana@example.com",
      to: ["owner@example.org"], cc: [], bcc: [], subject: "Invitation", text: "You have been invited.",
      messageId: "<invite-1@example.com>", references: [], attachments,
      receivedAt: "2026-12-05T03:00:00Z", direction: "incoming",
    }, { attachmentBytesById: bytes, account: { id: "acct-ruri", userId: "owner", provider: "gmail", generation: 1, leaseId: "lease" } });
    expect(mocks.invites).toHaveBeenCalledTimes(1);
    expect(mocks.invites).toHaveBeenCalledWith(expect.objectContaining({
      userId: "owner", messageId: "msg-1", accountId: "acct-ruri", attachments, bytesById: bytes,
    }));
  });
});
