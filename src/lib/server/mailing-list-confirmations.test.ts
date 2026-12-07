import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from }) }));
import { isExplicitUnsubscribeConfirmation, matchingConfirmationSource, reconcileMailingListConfirmations, type ConfirmationMessage } from "./mailing-list-confirmations";

const account = { id: "account", email: "reader@example.org", transport: "gmail_api", status: "connected" };
const source = { account_id: "account", list_key: "id:news.example.com", list_id: "news.example.com", sender: "News <news@example.com>" };
const message: ConfirmationMessage = {
  id: "confirmation", sender: "News <news@example.com>", recipients: [account.email],
  subject: "Unsubscribe confirmation", text_body: "You have been successfully unsubscribed.", received_at: "2026-11-07T01:00:00Z",
  mailing_list_metadata: { listId: source.list_id, unsubscribe: null, unsubscribePost: null, oneClickVerified: false,
    authentication: "mx.google.com; dmarc=pass (p=REJECT) header.from=example.com; spf=pass" },
};
const attempt = { id: "attempt", account_id: account.id, list_key: source.list_key, status: "request_sent", created_at: "2026-11-07T00:00:00Z", confirmed_at: null as string | null, sender_confirmed_at: null };
function query(result: unknown) {
  const q: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ["select", "eq", "not", "gte", "or", "order", "range", "update", "in", "is", "maybeSingle"]) q[method] = vi.fn(() => q);
  q.then = vi.fn((resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve));
  return q;
}
describe("explicit unsubscribe confirmation evidence", () => {
  it.each([
    ["Unsubscribe confirmation", "You have been successfully unsubscribed."],
    ["Subscription cancelled", "Your subscription has been cancelled."],
    ["配信停止完了", "配信停止の手続きが完了しました。"],
    ["退订成功", "您已成功退订。"],
  ])("accepts explicit completion: %s", (subject, text_body) => {
    expect(isExplicitUnsubscribeConfirmation({ ...message, subject, text_body }, account.email)).toBe(true);
  });
  it.each([
    ["Weekly news", "You have been unsubscribed."],
    ["Unsubscribe confirmation", "Click here to confirm your unsubscribe request."],
    ["Unsubscribe requested", "You have been unsubscribed."],
    ["Unsubscribe failed", "You have not been unsubscribed."],
    ["Unsubscribe confirmation", "If you have been unsubscribed, contact us."],
    ["Unsubscribe confirmation", "You have been unsubscribed. Processing may take 3 business days."],
    ["Re: Unsubscribe confirmation", "You have been unsubscribed."],
    ["Unsubscribe confirmation", "Forwarded message\nYou have been unsubscribed."],
    ["Unsubscribe confirmation", "> You have been unsubscribed."],
    ["配信停止受付", "配信停止の手続きが完了しました。"],
  ])("rejects ambiguous or quoted mail: %s / %s", (subject, text_body) => {
    expect(isExplicitUnsubscribeConfirmation({ ...message, subject, text_body }, account.email)).toBe(false);
  });
  it("requires the recipient and authenticated exact sender domain", () => {
    expect(isExplicitUnsubscribeConfirmation({ ...message, recipients: ["other@example.org"] }, account.email)).toBe(false);
    expect(isExplicitUnsubscribeConfirmation({ ...message, sender: "news@attacker.com" }, account.email)).toBe(false);
    for (const authentication of [null, "attacker.com; dmarc=pass header.from=example.com", "mx.google.com; dmarc=fail header.from=example.com"]) {
      expect(isExplicitUnsubscribeConfirmation({ ...message, mailing_list_metadata: { ...message.mailing_list_metadata!, authentication } }, account.email)).toBe(false);
    }
  });
  it("requires exact sender and disambiguates multiple lists", () => {
    const other = { ...source, list_key: "id:offers.example.com", list_id: "offers.example.com" };
    expect(matchingConfirmationSource(message, [source, other])).toEqual(source);
    expect(matchingConfirmationSource({ ...message, mailing_list_metadata: null }, [source, other])).toBeUndefined();
    expect(matchingConfirmationSource({ ...message, sender: "support@example.com" }, [source])).toBeUndefined();
  });
  it("ignores heuristic rows created from the confirmation itself", () => {
    const heuristic = { ...source, list_key: "sender:news@example.com", list_id: null };
    expect(matchingConfirmationSource({ ...message, mailing_list_metadata: null }, [source, heuristic])).toEqual(source);
    expect(matchingConfirmationSource({ ...message, mailing_list_metadata: null }, [heuristic])).toBeUndefined();
  });
});

describe("confirmation persistence and ownership", () => {
  beforeEach(() => vi.clearAllMocks());
  it("persists the matched attempt with tenant/account/list guards, and updates the returned status", async () => {
    const read = query({ data: [message], error: null });
    const write = query({ data: { id: attempt.id }, error: null });
    mocks.from.mockImplementation(table => table === "email_messages" ? read : write);
    const row = { ...attempt };
    await reconcileMailingListConfirmations("owner", [account], [source], [row]);
    expect(read.eq).toHaveBeenCalledWith("user_id", "owner");
    expect(read.eq).toHaveBeenCalledWith("account_id", account.id);
    expect(read.eq).toHaveBeenCalledWith("direction", "incoming");
    expect(read.not).toHaveBeenCalledWith("gmail_message_id", "is", null);
    expect(read.gte).toHaveBeenCalledWith("received_at", "2026-11-07T00:00:00.000Z");
    for (const [key, value] of [["user_id", "owner"], ["account_id", account.id], ["list_key", source.list_key], ["id", attempt.id]]) expect(write.eq).toHaveBeenCalledWith(key, value);
    expect(write.is).toHaveBeenCalledWith("confirmed_at", null);
    expect(write.is).toHaveBeenCalledWith("sender_confirmed_at", null);
    expect(write.in).toHaveBeenCalledWith("status", ["request_sent", "unknown"]);
    expect(row.confirmed_at).toBe(message.received_at);
  });
  it("does not use stale, wrong-list, untrusted or cross-account mail", async () => {
    const read = query({ data: [{ ...message, received_at: attempt.created_at }, { ...message, sender: "other@example.com" }], error: null });
    mocks.from.mockReturnValue(read);
    await reconcileMailingListConfirmations("owner", [account], [source], [{ ...attempt }]);
    expect(mocks.from).not.toHaveBeenCalledWith("email_mailing_list_attempts");
    mocks.from.mockClear();
    for (const row of [{ ...account, transport: "imap_smtp" }, { ...account, enabled: false }, { ...account, id: "other" }]) {
      await reconcileMailingListConfirmations("owner", [row], [source], [{ ...attempt }]);
    }
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("does not overwrite manual confirmation or confirm pending/failed attempts", async () => {
    for (const patch of [{ status: "pending" }, { status: "failed" }, { sender_confirmed_at: message.received_at }, { confirmed_at: message.received_at }]) {
      await reconcileMailingListConfirmations("owner", [account], [source], [{ ...attempt, ...patch }]);
    }
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("propagates storage failures without reporting a confirmed status", async () => {
    const row = { ...attempt };
    mocks.from.mockImplementation(table => table === "email_messages" ? query({ data: [message], error: null }) : query({ data: null, error: { message: "offline" } }));
    await expect(reconcileMailingListConfirmations("owner", [account], [source], [row])).rejects.toThrow("save unsubscribe confirmation");
    expect(row.confirmed_at).toBeNull();
  });
  it("reports read failures without attempting a status write", async () => {
    mocks.from.mockReturnValue(query({ data: null, error: { message: "offline" } }));
    await expect(reconcileMailingListConfirmations("owner", [account], [source], [{ ...attempt }])).rejects.toThrow("check unsubscribe confirmations");
    expect(mocks.from).not.toHaveBeenCalledWith("email_mailing_list_attempts");
  });
  it("bounds pagination and retains unresolved status when no message matches", async () => {
    const read = query({ data: Array.from({ length: 100 }, () => ({ ...message, subject: "Unsubscribe pending" })), error: null });
    mocks.from.mockReturnValue(read);
    const row = { ...attempt };
    await reconcileMailingListConfirmations("owner", [account], [source], [row]);
    expect(read.range).toHaveBeenCalledTimes(10);
    expect(read.range).toHaveBeenLastCalledWith(900, 999);
    expect(row.confirmed_at).toBeNull();
    expect(mocks.from).not.toHaveBeenCalledWith("email_mailing_list_attempts");
  });
  it("does not claim a successful update when a concurrent confirmation won", async () => {
    const row = { ...attempt };
    mocks.from.mockImplementation(table => table === "email_messages" ? query({ data: [message], error: null }) : query({ data: null, error: null }));
    await reconcileMailingListConfirmations("owner", [account], [source], [row]);
    expect(row.confirmed_at).toBeNull();
  });
});
