import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRulePreview } from "./useRulePreview";
import type { TriageRuleSetPreviewStatus } from "@/lib/api/email-triage-rules";
const api = vi.hoisted(() => ({ start: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/api/email-triage-rules", () => ({ previewTriageRuleSet: api.start, getTriageRuleSetPreview: api.get }));
const pending: TriageRuleSetPreviewStatus = { id: "preview-1", status: "pending", total: 4, completed: 0, matched: 0, failed: 0 };
const done = { ...pending, status: "succeeded" as const, completed: 4, matched: 3 };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(callback => { resolve = callback; }); return { promise, resolve }; }
beforeEach(() => { vi.useFakeTimers(); api.start.mockReset().mockResolvedValue({ preview: pending }); api.get.mockReset().mockResolvedValue(pending); });
afterEach(() => { vi.useRealTimers(); });
describe("rule preview lifecycle", () => {
  it("does not poll an immediately completed preview", async () => {
    api.start.mockResolvedValue({ preview: done });
    const { result } = renderHook(() => useRulePreview("draft", "failed"));
    await act(async () => { await result.current.start({}); });
    expect(result.current.preview).toEqual(done); expect(api.get).not.toHaveBeenCalled();
  });
  it("waits for a read to finish before scheduling the next read", async () => {
    const first = deferred<TriageRuleSetPreviewStatus>(); api.get.mockReturnValueOnce(first.promise).mockResolvedValueOnce(done);
    const { result } = renderHook(() => useRulePreview("draft", "failed"));
    await act(async () => { await result.current.start({}); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(api.get).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve({ ...pending, completed: 2 }); });
    expect(result.current.preview?.completed).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(api.get).toHaveBeenCalledTimes(2); expect(result.current.preview).toEqual(done);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(api.get).toHaveBeenCalledTimes(2);
  });
  it("pauses at 30 seconds and resumes the same run without a new POST", async () => {
    const { result } = renderHook(() => useRulePreview("draft", "failed"));
    await act(async () => { await result.current.start({}); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.paused).toBe(true); const calls = api.get.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); expect(api.get).toHaveBeenCalledTimes(calls);
    api.get.mockResolvedValue(done); await act(async () => { result.current.resume(); });
    expect(result.current.preview).toEqual(done); expect(result.current.paused).toBe(false); expect(api.start).toHaveBeenCalledTimes(1);
  });
  it("makes an unavailable progress read recoverable", async () => {
    api.get.mockResolvedValueOnce(null);
    const { result } = renderHook(() => useRulePreview("draft", "failed"));
    await act(async () => { await result.current.start({}); });
    expect(result.current.error).toBe(true); expect(result.current.paused).toBe(true);
    api.get.mockResolvedValue(done); await act(async () => { result.current.resume(); });
    expect(result.current.error).toBe(false); expect(result.current.preview).toEqual(done);
  });
  it("allows retrying a failed initial request", async () => {
    api.start.mockRejectedValueOnce(new Error("network unavailable")).mockResolvedValueOnce({ preview: done });
    const { result } = renderHook(() => useRulePreview("draft", "failed"));
    await act(async () => { await result.current.start({}); });
    expect(result.current.error).toBe(true); expect(result.current.loading).toBe(false);
    await act(async () => { await result.current.start({}); });
    expect(result.current.error).toBe(false); expect(result.current.preview).toEqual(done);
  });

  it("ignores POST results after the draft changes", async () => {
    const request = deferred<{ preview: TriageRuleSetPreviewStatus }>(); api.start.mockReturnValueOnce(request.promise);
    const { result, rerender } = renderHook(({ fingerprint }) => useRulePreview(fingerprint, "failed"), { initialProps: { fingerprint: "old" } });
    let running!: Promise<void>; act(() => { running = result.current.start({}); });
    rerender({ fingerprint: "new" });
    await act(async () => { request.resolve({ preview: done }); await running; });
    expect(result.current.preview).toBeNull(); expect(result.current.loading).toBe(false); expect(api.get).not.toHaveBeenCalled();
  });
  it("aborts a stale read and ignores its late response", async () => {
    const request = deferred<TriageRuleSetPreviewStatus>(); api.get.mockReturnValueOnce(request.promise);
    const { result, rerender } = renderHook(({ fingerprint }) => useRulePreview(fingerprint, "failed"), { initialProps: { fingerprint: "old" } });
    await act(async () => { await result.current.start({}); });
    const signal: AbortSignal = api.get.mock.calls[0][1]; rerender({ fingerprint: "new" });
    expect(signal.aborted).toBe(true);
    await act(async () => { request.resolve(done); }); expect(result.current.preview).toBeNull();
  });
  it("aborts an in-flight read at the polling deadline", async () => {
    const request = deferred<TriageRuleSetPreviewStatus>(); api.get.mockReturnValueOnce(request.promise);
    const { result, unmount } = renderHook(() => useRulePreview("draft", "failed"));
    await act(async () => { await result.current.start({}); });
    const signal: AbortSignal = api.get.mock.calls[0][1];
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(signal.aborted).toBe(true); expect(result.current.paused).toBe(true);
    await act(async () => { request.resolve(done); }); expect(result.current.preview).toEqual(pending);
    unmount(); expect(vi.getTimerCount()).toBe(0);
  });
});
