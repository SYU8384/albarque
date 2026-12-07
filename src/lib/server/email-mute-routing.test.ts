import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inserted: undefined as Record<string, unknown> | undefined,
  enqueued: vi.fn(),
  admit: vi.fn(),
  mute: vi.fn(),
  settle: vi.fn(async (input: { classify?: (context: unknown) => Promise<unknown> }) => {
    const candidate = await input.classify?.({});
    return { message: { id: "msg-1" }, settledBy: candidate ? "classification" : "unchanged" };
  }),
}));
vi.mock("./email-mute", () => ({ routeMutedConversationArrival: mocks.mute }));
vi.mock("./email-calendar-invites", () => ({ persistEmailCalendarInvites: vi.fn(async () => 0) }));
vi.mock("./email-connectors", () => ({
  findRouteByKey: async () => ({ user_id: "owner", route_key: "route", verification_token: null }),
  getFirstConfiguredConnector: vi.fn(),
}));
vi.mock("./email-conversation-lifecycle", () => ({ admitConversationEvent: mocks.admit }));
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
        select: () => chain, eq: () => chain, gt: () => chain, is: () => chain, not: () => chain,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: (payload: Record<string, unknown>) => {
          if (table === "email_messages") mocks.inserted = payload;
          return chain;
        },
        upsert: async () => ({ error: null }),
        update: () => chain,
        single: async () => ({ data: table === "email_messages" ? { id: "msg-1", user_id: "owner", ...mocks.inserted } : null, error: null }),
        then: (resolve: (value: unknown) => void) => resolve({ data: [], error: null }),
      };
      return chain;
    },
  }),
}));

import { routeInboundEmail } from "./email-inbound-routing";

const reply = (direction: "incoming" | "outgoing" = "incoming") => ({
  routeKey: "route", resendEmailId: `reply-${direction}`, from: "colleague@example.org", to: ["owner@example.com"], cc: [], bcc: [],
  subject: "Re: Planning", text: "Could you look at the agenda for Thursday and tell me what you think?",
  messageId: "<reply@example.org>", inReplyTo: "<start@example.org>", references: ["<start@example.org>"], attachments: [],
  receivedAt: "2026-12-06T09:00:00Z", direction,
});

describe("routeInboundEmail with a muted conversation", () => {
  beforeEach(() => {
    mocks.inserted = undefined;
    mocks.enqueued.mockReset().mockResolvedValue({ enqueued: true, duplicate: false });
    mocks.admit.mockReset().mockResolvedValue(undefined);
    mocks.settle.mockClear();
    mocks.mute.mockReset();
  });

  it("stops after storing new mail in a muted conversation: no rules, triage or conversation follow-up", async () => {
    mocks.mute.mockResolvedValue("muted");
    const result = await routeInboundEmail(reply());
    expect(result).toEqual({ routed: true, duplicate: false, muted: true });
    expect(mocks.mute).toHaveBeenCalledWith("owner", expect.objectContaining({ id: "msg-1", direction: "incoming" }), expect.anything());
    expect(mocks.admit).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.enqueued).not.toHaveBeenCalled();
  });

  it.each(["unmuted", "none"] as const)("routes as usual when the mute check returns %s", async (outcome) => {
    mocks.mute.mockResolvedValue(outcome);
    const result = await routeInboundEmail(reply());
    expect(result).not.toHaveProperty("muted");
    expect(mocks.admit).toHaveBeenCalledWith("owner", "msg-1", expect.anything());
    expect(mocks.settle).toHaveBeenCalled();
  });
});
