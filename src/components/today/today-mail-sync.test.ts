import { afterEach, describe, expect, it, vi } from "vitest";
import { emailIdsOf, reopenEmailsInInbox, requestQueueOf, settleEmailsInInbox } from "./today-mail-sync";

const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

describe("Today's Done and Dismiss reach the Inbox", () => {
  it("names every delivery copy and the queue the request was in", () => {
    expect(emailIdsOf({ id: "a", deliveryCopies: [{ id: "b", accountId: "x", isUnread: false, workflowState: "suggestions" }] })).toEqual(["a", "b"]);
    expect(requestQueueOf({ triage: { queue: "needs_reply" } } as never)).toBe("needs_reply");
    expect(requestQueueOf({ triage: { queue: "to_do" } } as never)).toBe("to_do");
    expect(requestQueueOf({ triage: { queue: "review" } } as never)).toBe("to_do");
  });
  it("moves the emails to Done in one bulk call", async () => {
    const fetchMock = vi.fn(async () => ok({ updatedCount: 2, updated: ["a", "b"] }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await settleEmailsInInbox(["a", "b"])).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/email/messages/bulk");
    expect(JSON.parse(String(init.body))).toEqual({ action: "move_done", messageIds: ["a", "b"] });
  });
  it("reports a partial failure and never throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ updatedCount: 0, errors: [{ messageId: "a", error: "gone" }] })));
    expect(await settleEmailsInInbox(["a"])).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect(await settleEmailsInInbox(["a"])).toBe(false);
  });
  it("sends nothing for no emails", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await settleEmailsInInbox([])).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("restores each email to the queue it came from", async () => {
    const fetchMock = vi.fn(async () => ok({ message: {} }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await reopenEmailsInInbox(["a", "b"], "needs_reply")).toBe(true);
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url]) => url)).toEqual(["/api/email/messages/a/triage", "/api/email/messages/b/triage"]);
    for (const [, init] of calls) {
      expect(init.method).toBe("PATCH");
      expect(JSON.parse(String(init.body))).toEqual({ disposition: "inbox", queue: "needs_reply" });
    }
  });
  it("restores to the to-do queue by default and reports a failure", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await reopenEmailsInInbox(["a"])).toBe(false);
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toMatchObject({ queue: "to_do" });
  });
});
