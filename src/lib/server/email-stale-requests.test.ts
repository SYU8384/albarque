// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const apply = vi.hoisted(() => vi.fn());
vi.mock("./email-triage-mutations", () => ({ applyEmailTriageUpdate: apply }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("db must be injected"); } }));
import { closeLapsedRequests, closeRequestsConfirmedByEmail, closeSettledRequests, listCompletedEmailRequests, selectLapsedRequests, selectSettledRequests,
  type AutomationAccount, type LaterMailRow, type OpenRequestRow, type SettlementRow } from "./email-stale-requests";

const now = new Date("2026-11-22T12:00:00Z");
const day = 86_400_000;
const at = (days: number) => new Date(now.getTime() + days * day).toISOString();
const account: AutomationAccount = { id: "acc", enabled: true, ai_enabled: true, status: "connected", automation_since: null };
const row = (patch: Partial<OpenRequestRow> = {}): OpenRequestRow => ({
  id: "m1", account_id: "acc", subject: "Form", direction: "incoming", received_at: at(-30), conversation_activity_at: null,
  triage_priority: "medium", triage_flags: [], triage_due_at: at(-20), triage_suggested_action: "Submit the form.",
  triage_user_locked_fields: [], ...patch,
});

function fakeDb(tables: Record<string, unknown[]>) {
  const chain = (rows: unknown[]): unknown => new Proxy({}, {
    get: (_, prop) => {
      if (prop === "then") return (resolve: (value: unknown) => void) => resolve({ data: rows, error: null });
      if (prop === "maybeSingle" || prop === "single") {
        return () => Promise.resolve({ data: rows[0] ?? null, error: null });
      }
      return () => chain(rows);
    },
  });
  return { from: (table: string) => ({ select: () => chain(tables[table] ?? []) }) } as never;
}

beforeEach(() => apply.mockReset());

describe("Stripe request confirmation", () => {
  const sender = "notifications@stripe.com";
  const request: SettlementRow = {
    ...row({ received_at: at(-1), triage_suggested_action: "Review Stripe’s open task and provide the requested identity document.", triage_flags: ["deadline", "risk"] }),
    normalized_from_email: sender, triage_updated_at: at(-1),
  };
  const receipt: LaterMailRow = {
    id: "0eefcda2-6494-4b5c-96db-07c695d04fc4", normalized_from_email: sender, account_id: account.id,
    subject: "Thank you for providing additional information", received_at: at(0),
    triage_summary: "Automated Stripe account-status notice confirms additional information was provided and directs the recipient to review completed tasks/account status. No explicit outstanding request or account problem is stated.",
    triage_queue: "review", triage_disposition: "inbox", direction: "incoming",
  };

  it("saves and reads the evidence ID and timestamp through the existing triage write", async () => {
    const db = fakeDb({ email_messages: [request, receipt], email_accounts: [account] });
    expect(await closeSettledRequests("user-1", now, db)).toEqual({ closed: 1 });
    expect(apply).toHaveBeenCalledExactlyOnceWith("user-1", request.id, {
      disposition: "archived", expectedUpdatedAt: request.triage_updated_at,
      reason: expect.stringContaining("Stripe confirmed it received the information."),
    }, "system", db);
    const archived = { ...request, triage_reason: apply.mock.calls[0][2].reason, triage_queue: "to_do", triage_updated_at: now.toISOString() };
    expect(await listCompletedEmailRequests("user-1", fakeDb({ email_messages: [archived, { ...archived, triage_reason: "Archived in Gmail." }] }))).toEqual([{
      id: request.id, title: request.triage_suggested_action, queue: "to_do", confirmationId: receipt.id,
      completedAt: now.toISOString(), updatedAt: now.toISOString(),
      reason: expect.stringContaining("Stripe confirmed it received the information."),
    }]);
  });

  it("closes the request as soon as the classified receipt is available", async () => {
    const db = fakeDb({ email_messages: [request], email_accounts: [account] });
    expect(await closeRequestsConfirmedByEmail("user-1", receipt, now, db)).toEqual({ closed: 1 });
    expect(apply).toHaveBeenCalledExactlyOnceWith("user-1", request.id, expect.objectContaining({
      disposition: "archived", reason: expect.stringContaining(receipt.id),
    }), "system", db);
  });

  it("requires a unique original request, the same mailbox, and completion wording", () => {
    expect(selectSettledRequests([request, { ...request, id: "another" }], [receipt], [account])).toEqual([]);
    expect(selectSettledRequests([request], [{ ...receipt, account_id: "other" }], [account])).toEqual([]);
    expect(selectSettledRequests([request], [{ ...receipt, triage_queue: "to_do" }], [account])).toEqual([]);
    expect(selectSettledRequests([request], [{ ...receipt, triage_summary: "Update your account status." }], [account])).toEqual([]);
    expect(selectSettledRequests([{ ...request, triage_user_locked_fields: ["disposition"] }], [receipt], [account])).toEqual([]);
    expect(selectSettledRequests([{ ...request, triage_flags: ["security"] }], [receipt], [account])).toEqual([]);
  });
});

describe("selectLapsedRequests", () => {
  it("returns lapsed requests with the reason", () => {
    expect(selectLapsedRequests([row()], [account], now)).toEqual([{ id: "m1", reason: expect.stringContaining("deadline passed") }]);
  });
  it("leaves undated, future-dated and outgoing mail alone", () => {
    expect(selectLapsedRequests([row({ triage_due_at: null }), row({ id: "m2", triage_due_at: at(3) }), row({ id: "m3", direction: "outgoing" })], [account], now)).toEqual([]);
  });
  it("respects the User's own queue and disposition choices", () => {
    expect(selectLapsedRequests([row({ triage_user_locked_fields: ["queue"] })], [account], now)).toEqual([]);
    expect(selectLapsedRequests([row({ triage_user_locked_fields: ["disposition"] })], [account], now)).toEqual([]);
    expect(selectLapsedRequests([row({ triage_user_locked_fields: ["priority"] })], [account], now)).toHaveLength(1);
  });
  it("honours the account's automation setting and start", () => {
    expect(selectLapsedRequests([row()], [{ ...account, ai_enabled: false }], now)).toEqual([]);
    expect(selectLapsedRequests([row()], [{ ...account, enabled: false }], now)).toEqual([]);
    expect(selectLapsedRequests([row()], [{ ...account, status: "needs_reauth" }], now)).toEqual([]);
    expect(selectLapsedRequests([row()], [{ ...account, automation_since: at(-10) }], now)).toEqual([]);
    expect(selectLapsedRequests([row({ received_at: at(-5) })], [{ ...account, automation_since: at(-10) }], now)).toHaveLength(1);
    expect(selectLapsedRequests([row({ account_id: null })], [account], now)).toEqual([]);
    expect(selectLapsedRequests([row({ account_id: "other" })], [account], now)).toEqual([]);
  });
});

describe("closeLapsedRequests", () => {
  it("archives each lapsed request as the system with its reason written on it", async () => {
    const db = fakeDb({ email_messages: [row(), row({ id: "m2", triage_due_at: null })], email_accounts: [account] });
    expect(await closeLapsedRequests("user-1", now, db)).toEqual({ closed: 1 });
    expect(apply).toHaveBeenCalledExactlyOnceWith("user-1", "m1",
      { disposition: "archived", reason: expect.stringMatching(/^Closed automatically: its deadline passed/) }, "system", db);
  });
  it("keeps going when one message changed under it", async () => {
    apply.mockRejectedValueOnce(new Error("[conflict]"));
    const db = fakeDb({ email_messages: [row(), row({ id: "m2" })], email_accounts: [account] });
    expect(await closeLapsedRequests("user-1", now, db)).toEqual({ closed: 1 });
    expect(apply).toHaveBeenCalledTimes(2);
  });
  it("closes at most one hundred in a pass so a backlog drains over several", async () => {
    const rows = Array.from({ length: 150 }, (_, index) => row({ id: "m" + index }));
    expect(await closeLapsedRequests("user-1", now, fakeDb({ email_messages: rows, email_accounts: [account] }))).toEqual({ closed: 100 });
  });
  it("uses the owner's configured time zone when checking passed-event material reviews", async () => {
    const followUp = row({
      id: "m-jst",
      subject: "Joint Seminar Nov 20 Slides",
      received_at: "2026-11-19T22:00:00.000Z", // 2026-11-20 07:00 JST
      triage_due_at: null,
      triage_suggested_action: "Review the slides and share comments or suggestions.",
    });
    const postEventFollowUp = { ...followUp, id: "m-post", received_at: "2026-11-20T22:00:00.000Z" }; // 2026-11-21 07:00 JST
    const db = fakeDb({
      email_messages: [followUp, postEventFollowUp],
      email_accounts: [account],
      manager_proactive_settings: [{ time_zone: "Asia/Tokyo" }],
    });
    expect(await closeLapsedRequests("user-1", new Date("2026-11-22T12:00:00Z"), db)).toEqual({ closed: 1 });
    expect(apply).toHaveBeenCalledExactlyOnceWith("user-1", "m-jst",
      { disposition: "archived", reason: expect.stringContaining("event it prepares for has passed") }, "system", db);
  });
});
