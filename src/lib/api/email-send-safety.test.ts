import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ send: vi.fn(), get: vi.fn() }));
vi.mock("./client", () => ({ apiSend: api.send, apiGet: api.get }));
vi.mock("../mailbox-cache", () => ({ invalidateMailboxCaches: vi.fn() }));
import { sendEmailDraft } from "./email-drafts";
const queuedSend = { id: "intent", draftId: "draft", state: "pending", sendAt: "2026-11-01T00:00:10Z", undoUntil: "2026-11-01T00:00:10Z", completedAt: null };
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); api.send.mockResolvedValue({ queuedSend, ownerId: "owner" }); });
afterEach(() => vi.useRealTimers());
it("does not turn a queued response into a successful send before provider confirmation", async () => {
  api.get.mockResolvedValueOnce({ send: queuedSend }).mockResolvedValueOnce({ send: { ...queuedSend, state: "completed", completedAt: "2026-11-01T00:00:12Z" } });
  const promise = sendEmailDraft("draft");
  const accepted = expect(promise).resolves.toEqual({ sentAt: "2026-11-01T00:00:12Z" });
  await vi.advanceTimersByTimeAsync(1000);
  await accepted;
  expect(api.send).toHaveBeenCalledOnce();
});
it("retains the draft when cancelled without issuing another send", async () => {
  api.get.mockResolvedValue({ send: { ...queuedSend, state: "cancelled" } });
  await expect(sendEmailDraft("draft")).rejects.toThrow("Sending cancelled");
  expect(api.send).toHaveBeenCalledOnce();
});
it("does not retry a POST after a failed status lookup", async () => {
  api.get.mockRejectedValue(new Error("Offline"));
  await expect(sendEmailDraft("draft")).rejects.toThrow("Offline");
  expect(api.send).toHaveBeenCalledOnce();
});
it("returns a scheduled authorization immediately without pretending it was sent", async () => {
  await expect(sendEmailDraft("draft", undefined, { scheduledAt: "2026-11-02T00:00:00Z" })).resolves.toMatchObject({ queuedSend });
  expect(api.get).not.toHaveBeenCalled();
});
it("resolves on queueing for callers that follow the outcome through the send-safety provider", async () => {
  const queuedEvents: unknown[] = [];
  const listener = (event: Event) => queuedEvents.push((event as CustomEvent).detail);
  window.addEventListener("om-email-send-queued", listener);
  await expect(sendEmailDraft("draft", undefined, { expectedUpdatedAt: "v1" }, { resolveWhenQueued: true })).resolves.toMatchObject({ queuedSend });
  window.removeEventListener("om-email-send-queued", listener);
  expect(api.get).not.toHaveBeenCalled();
  expect(queuedEvents).toEqual([{ send: queuedSend, ownerId: "owner" }]);
});
it("returns a direct receipt unchanged when delayed sending is off", async () => {
  api.send.mockResolvedValue({ sentAt: "2026-11-01T00:00:01Z" });
  await expect(sendEmailDraft("draft", undefined, undefined, { resolveWhenQueued: true })).resolves.toEqual({ sentAt: "2026-11-01T00:00:01Z" });
  expect(api.get).not.toHaveBeenCalled();
});
