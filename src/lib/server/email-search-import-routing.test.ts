import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inserted: undefined as Record<string, unknown> | undefined,
  duplicate: null as Record<string, unknown> | null,
  enqueued: vi.fn(),
  admit: vi.fn(),
  rule: vi.fn(),
  mute: vi.fn(),
  rpc: vi.fn(),
  learning: vi.fn(),
}));
vi.mock("./email-mute", () => ({ routeMutedConversationArrival: mocks.mute }));
vi.mock("./email-calendar-invites", () => ({ persistEmailCalendarInvites: vi.fn(async () => 0) }));
vi.mock("./email-connectors", () => ({
  findRouteByKey: async () => ({ user_id: "owner", route_key: "route", verification_token: null }),
  getFirstConfiguredConnector: vi.fn(),
}));
vi.mock("./email-conversation-lifecycle", () => ({ admitConversationEvent: mocks.admit }));
vi.mock("./email-triage-rules", () => ({
  applyExplicitEmailTriageRule: mocks.rule,
  emailTriagePatchRespectingUserRules: (_m: unknown, patch: unknown) => patch,
}));
vi.mock("./organization-triage-rule-store", () => ({
  applyActiveOrganizationTriageRules: vi.fn().mockResolvedValue({ matched: false }),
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
    rpc: mocks.rpc,
    from: (table: string) => {
      let selectingDuplicate = false;
      const chain: Record<string, unknown> = {
        select: (columns?: string) => { selectingDuplicate = table === "email_messages" && typeof columns === "string" && columns.includes("triage_reason"); return chain; },
        eq: () => chain, gt: () => chain, is: () => chain, not: () => chain, like: () => chain,
        maybeSingle: async () => ({ data: selectingDuplicate ? mocks.duplicate : null, error: null }),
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
import { searchImportInsertFields, searchImportPlacement } from "./email-search-import";

const oldMail = (direction: "incoming" | "outgoing" = "incoming") => ({
  routeKey: "route", resendEmailId: `old-${direction}`, from: "colleague@example.org", to: ["owner@example.com"], cc: [], bcc: [],
  subject: "Contract renewal 2024", text: "Please sign and return the renewal by Friday, it is urgent.",
  messageId: "<old@example.org>", references: [], attachments: [],
  receivedAt: "2024-03-01T09:00:00Z", direction,
});

describe("older mail imported by a whole-mailbox search", () => {
  beforeEach(() => {
    mocks.inserted = undefined;
    mocks.duplicate = null;
    mocks.enqueued.mockReset().mockResolvedValue({ enqueued: true, duplicate: false });
    mocks.admit.mockReset().mockResolvedValue(undefined);
    mocks.rule.mockReset().mockResolvedValue({ matched: false });
    mocks.mute.mockReset().mockResolvedValue("none");
    mocks.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  });

  it.each(["inbox", "archived"] as const)("is stored in its provider mailbox (%s), unsorted, and skips rules, triage and work", async (placement) => {
    const result = await routeInboundEmail(oldMail(), { searchImport: { placement } });
    expect(result).toEqual({ routed: true, duplicate: false, searchImport: true });
    expect(mocks.inserted).toMatchObject({
      search_imported_at: expect.any(String),
      triage_disposition: placement,
      triage_queue: "fyi",
      triage_priority: "low",
      triage_flags: [],
      triage_due_at: null,
      classifier_source: "system",
      llm_called: false,
      triage_decision_evidence: expect.objectContaining({ skipReason: "mailbox_search_import", needsLlmConfirmation: false, skippedLlm: true }),
    });
    // Only the display preparation runs; never conversation admission, rules, triage or mute routing.
    expect(mocks.rpc).toHaveBeenCalledWith("om_prepare_conversation_presentation", { p_user: "owner", p_message: "msg-1" });
    expect(mocks.admit).not.toHaveBeenCalled();
    expect(mocks.rule).not.toHaveBeenCalled();
    expect(mocks.enqueued).not.toHaveBeenCalled();
    expect(mocks.mute).not.toHaveBeenCalled();
  });

  it("keeps the direction of sent mail and does not file it as Inbox mail", async () => {
    await routeInboundEmail(oldMail("outgoing"), { searchImport: { placement: "archived" } });
    expect(mocks.inserted).toMatchObject({ search_imported_at: expect.any(String), direction: "outgoing" });
    expect(mocks.inserted).not.toHaveProperty("triage_queue", "fyi");
  });

  it("does not admit an already stored copy to conversation triage again", async () => {
    mocks.duplicate = { id: "existing", account_id: null, direction: "incoming", classifier_source: "fallback", triage_decision_evidence: {}, triage_reason: "x" };
    const result = await routeInboundEmail(oldMail(), { searchImport: { placement: "inbox" } });
    expect(result).toEqual({ routed: true, duplicate: true });
    expect(mocks.admit).not.toHaveBeenCalled();
  });

  it("routes ordinary mail as before", async () => {
    const result = await routeInboundEmail(oldMail());
    expect(result).not.toHaveProperty("searchImport");
    expect(mocks.inserted).not.toHaveProperty("search_imported_at");
    expect(mocks.admit).toHaveBeenCalledWith("owner", "msg-1", expect.anything());
  });
});

describe("search import placement", () => {
  it("uses Gmail's INBOX label and other providers' folder role", () => {
    expect(searchImportPlacement("gmail_api", "all", ["INBOX", "UNREAD"])).toBe("inbox");
    expect(searchImportPlacement("gmail_api", "all", ["CATEGORY_UPDATES"])).toBe("archived");
    expect(searchImportPlacement("graph", "inbox", [])).toBe("inbox");
    expect(searchImportPlacement("graph", "archive", [])).toBe("archived");
    expect(searchImportPlacement("imap_smtp", "custom", ["\\Seen"])).toBe("archived");
  });

  it("never sets a due date, flags or a work queue", () => {
    const fields = searchImportInsertFields({ subject: "S" }, { placement: "inbox" }, "2026-12-06T00:00:00Z");
    expect(fields).toMatchObject({ triage_queue: "fyi", triage_due_at: null, triage_flags: [], search_imported_at: "2026-12-06T00:00:00Z" });
  });
});
