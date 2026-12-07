import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { dispatchEmailSendSettled } from "@/lib/email-send-events";
import type { QueuedEmailSend } from "@/lib/email-send-queue";
import { useQueuedDraftSend } from "./use-queued-draft-send";

const mailDrafts = vi.hoisted(() => ({ sendEmailDraft: vi.fn() }));
const transport = vi.hoisted(() => ({ mailDrafts }));
vi.mock("@/lib/product-transport/context", () => ({ useProductTransport: () => transport }));

const queuedSend = (overrides: Partial<QueuedEmailSend> = {}): QueuedEmailSend => {
  const at = new Date(Date.now() + 10_000).toISOString();
  return { id: "s1", draftId: "d1", subject: "Re: Budget", sendAt: at, undoUntil: at, state: "pending", completedAt: null, ...overrides };
};
const settle = (state: QueuedEmailSend["state"], draftId = "d1") =>
  act(() => dispatchEmailSendSettled({ ownerId: "owner", send: queuedSend({ draftId, state }) }));

beforeEach(() => { mailDrafts.sendEmailDraft.mockReset(); });

it("asks the server to return once the send is queued and tracks the draft until it settles", async () => {
  mailDrafts.sendEmailDraft.mockResolvedValue({ queuedSend: queuedSend() });
  const onSettled = vi.fn();
  const { result } = renderHook(() => useQueuedDraftSend());
  let outcome: Awaited<ReturnType<typeof result.current.send>> | undefined;
  await act(async () => { outcome = await result.current.send("d1", "Send failed", { expectedUpdatedAt: "v1" }, onSettled); });
  expect(mailDrafts.sendEmailDraft).toHaveBeenCalledWith("d1", "Send failed", { expectedUpdatedAt: "v1" }, { resolveWhenQueued: true });
  expect(outcome).toMatchObject({ queued: true });
  expect(result.current.isSending("d1")).toBe(true);

  settle("cancelled", "other-draft");
  expect(onSettled).not.toHaveBeenCalled();
  expect(result.current.isSending("d1")).toBe(true);

  settle("cancelled");
  expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ draftId: "d1", state: "cancelled" }));
  expect(result.current.isSending("d1")).toBe(false);
  // Undone: the item comes back, so it is not hidden as sent.
  expect(result.current.wasSent("d1")).toBe(false);
});

it("hides a completed send until the caller reloads", async () => {
  mailDrafts.sendEmailDraft.mockResolvedValue({ queuedSend: queuedSend() });
  const { result } = renderHook(() => useQueuedDraftSend());
  await act(async () => { await result.current.send("d1"); });
  settle("completed");
  expect(result.current.isSending("d1")).toBe(false);
  expect(result.current.wasSent("d1")).toBe(true);
});

it("reports a direct send when delayed sending is off", async () => {
  mailDrafts.sendEmailDraft.mockResolvedValue({ sentAt: "2026-12-05T00:00:00Z" });
  const onSettled = vi.fn();
  const { result } = renderHook(() => useQueuedDraftSend());
  let outcome: Awaited<ReturnType<typeof result.current.send>> | undefined;
  await act(async () => { outcome = await result.current.send("d1", undefined, undefined, onSettled); });
  expect(outcome).toEqual({ queued: false, sentAt: "2026-12-05T00:00:00Z" });
  expect(result.current.isSending("d1")).toBe(false);
  settle("completed");
  expect(onSettled).not.toHaveBeenCalled();
});

it("stops listening when the caller unmounts", async () => {
  mailDrafts.sendEmailDraft.mockResolvedValue({ queuedSend: queuedSend() });
  const onSettled = vi.fn();
  const { result, unmount } = renderHook(() => useQueuedDraftSend());
  await act(async () => { await result.current.send("d1", undefined, undefined, onSettled); });
  unmount();
  dispatchEmailSendSettled({ ownerId: "owner", send: queuedSend({ state: "cancelled" }) });
  expect(onSettled).not.toHaveBeenCalled();
});

it("lets a send error reach the caller", async () => {
  mailDrafts.sendEmailDraft.mockRejectedValue(new Error("Draft changed"));
  const { result } = renderHook(() => useQueuedDraftSend());
  await expect(result.current.send("d1")).rejects.toThrow("Draft changed");
  expect(result.current.isSending("d1")).toBe(false);
});
