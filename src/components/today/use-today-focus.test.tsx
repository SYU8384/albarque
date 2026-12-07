import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTodayFocus } from "./use-today-focus";
const source = { key: "paper", kind: "project" as const, id: "10000000-0000-4000-8000-000000000001", version: "v1" };
afterEach(() => { vi.unstubAllGlobals(); window.sessionStorage?.clear(); });
it("does not block source rendering and discards old-owner or changed-source responses", async () => {
  const pending: Array<(value: Response) => void> = [];
  const fetcher = vi.fn(() => new Promise<Response>(resolve => pending.push(resolve)));
  vi.stubGlobal("fetch", fetcher);
  const { result, rerender } = renderHook(({ owner, version }) => useTodayFocus(owner, "2026-11-07", "en", [{ ...source, version }], true), { initialProps: { owner: "one", version: "v1" } });
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  rerender({ owner: "two", version: "v2" });
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  await act(async () => pending[0](Response.json({ work: [{ key: "paper", reason: "old" }], mail: [], assessedAt: "now", incomplete: false })));
  expect(result.current.result).toBeUndefined();
  await act(async () => pending[1](Response.json({ work: [{ key: "paper", reason: "current" }], mail: [], assessedAt: "now", incomplete: false })));
  expect(result.current.result?.work[0].reason).toBe("current");
});
it("reports unavailable assessment without inventing a fallback priority", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })));
  const { result } = renderHook(() => useTodayFocus("failed", "2026-11-07", "en", [source], true));
  await waitFor(() => expect(result.current.failed).toBe(true)); expect(result.current.result).toBeUndefined();
});

it("refreshes a partial review instead of serving the cached incomplete result",async()=>{
 const fetcher=vi.fn().mockResolvedValueOnce(Response.json({work:[],mail:[],assessedAt:"first",incomplete:true})).mockResolvedValueOnce(Response.json({work:[],mail:[],assessedAt:"retry",incomplete:false}));
 vi.stubGlobal("fetch",fetcher);
 const {result,rerender}=renderHook(({refresh})=>useTodayFocus("retry-partial","2026-11-08","en",[source],true,refresh),{initialProps:{refresh:0}});
 await waitFor(()=>expect(result.current.result?.incomplete).toBe(true));
 rerender({refresh:1});
 await waitFor(()=>expect(result.current.result?.assessedAt).toBe("retry"));
 expect(fetcher).toHaveBeenCalledTimes(2);
});
it("retains the last complete selection while refreshing sources and after a failed retry", async () => {
  const pending: Array<(value: Response) => void> = [];
  const fetcher = vi.fn(() => new Promise<Response>(resolve => pending.push(resolve)));
  vi.stubGlobal("fetch", fetcher);
  const { result, rerender } = renderHook(({ ready, refresh }) => useTodayFocus("stable-refresh", "2026-11-08", "en", [source], ready, refresh), { initialProps: { ready: true, refresh: 0 } });
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  await act(async () => pending[0](Response.json({ work: [{ key: "paper", reason: "Review the handoff" }], mail: [], assessedAt: "first", incomplete: false })));
  expect(result.current.result?.work[0].key).toBe("paper");
  rerender({ ready: false, refresh: 0 });
  expect(result.current.result?.work[0].key).toBe("paper");
  rerender({ ready: true, refresh: 1 });
  expect(result.current.result?.work[0].key).toBe("paper");
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  await act(async () => pending[1](Response.json({ error: "unavailable", code: "capacity_wait" }, { status: 503 })));
  expect(result.current.failed).toBe(true);
  expect(result.current.result?.work[0].key).toBe("paper");
});

it("reuses a fresh selection after a source reload instead of rerunning inference", async () => {
  const fetcher = vi.fn(async () => Response.json({ work: [], mail: [], assessedAt: "cached", incomplete: false }));
  vi.stubGlobal("fetch", fetcher);
  const { result, rerender } = renderHook(({ ready }) => useTodayFocus("cache-owner", "2026-11-08", "en", [source], ready), { initialProps: { ready: true } });
  await waitFor(() => expect(result.current.result?.assessedAt).toBe("cached"));
  rerender({ ready: false });
  expect(result.current.result?.assessedAt).toBe("cached");
  rerender({ ready: true });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("does not lose an explicit retry when source loading interrupts the debounce", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ work: [], mail: [], assessedAt: "before", incomplete: false }))
    .mockResolvedValueOnce(Response.json({ work: [{ key: "paper", reason: "Updated" }], mail: [], assessedAt: "after", incomplete: false }));
  vi.stubGlobal("fetch", fetcher);
  const { result, rerender } = renderHook(({ ready, refresh }) => useTodayFocus("interrupted-retry", "2026-11-08", "en", [source], ready, refresh), { initialProps: { ready: true, refresh: 0 } });
  await waitFor(() => expect(result.current.result?.assessedAt).toBe("before"));
  rerender({ ready: true, refresh: 1 });
  rerender({ ready: false, refresh: 1 });
  rerender({ ready: true, refresh: 1 });
  await waitFor(() => expect(result.current.result?.assessedAt).toBe("after"));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("keeps a complete selection when a later review has incomplete coverage", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ work: [{ key: "paper", reason: "Keep this" }], mail: [], assessedAt: "complete", incomplete: false }))
    .mockResolvedValueOnce(Response.json({ work: [], mail: [], assessedAt: "partial", incomplete: true }));
  vi.stubGlobal("fetch", fetcher);
  const { result, rerender } = renderHook(({ refresh }) => useTodayFocus("partial-preservation", "2026-11-08", "en", [source], true, refresh), { initialProps: { refresh: 0 } });
  await waitFor(() => expect(result.current.result?.assessedAt).toBe("complete"));
  rerender({ refresh: 1 });
  await waitFor(() => expect(result.current.incomplete).toBe(true));
  expect(result.current.result?.assessedAt).toBe("complete");
});

 it("automatically recovers from capacity pressure with spaced retries", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: "capacity_wait" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ code: "capacity_wait" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ work: [], mail: [], assessedAt: "recovered", incomplete: false }));
  vi.stubGlobal("fetch", fetcher);
  const { result, unmount } = renderHook(() => useTodayFocus("auto-recovery", "2026-11-09", "en", [source], true));
  try {
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(result.current.failed).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.result?.assessedAt).toBe("recovered");
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally { unmount(); vi.useRealTimers(); }
 });
 it.each([401, 403])("does not automatically retry denied access (%s)", async status => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => Response.json({}, { status }));
  vi.stubGlobal("fetch", fetcher);
  const { unmount } = renderHook(() => useTodayFocus(`denied-${status}`, "2026-11-09", "en", [source], true));
  try {
    await act(() => vi.advanceTimersByTimeAsync(300));
    await act(() => vi.advanceTimersByTimeAsync(600000));
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { unmount(); vi.useRealTimers(); }
 });
 it("cancels pending recovery when the surface becomes inactive", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => Response.json({ code: "capacity_wait" }, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  const { rerender, unmount } = renderHook(({ ready }) => useTodayFocus("inactive-recovery", "2026-11-09", "en", [source], ready), { initialProps: { ready: true } });
  try {
    await act(() => vi.advanceTimersByTimeAsync(300));
    rerender({ ready: false });
    await act(() => vi.advanceTimersByTimeAsync(600000));
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { unmount(); vi.useRealTimers(); }
 });

it("silently retries incomplete coverage and pauses recovery while hidden", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ work: [], mail: [], assessedAt: "partial", incomplete: true }))
    .mockResolvedValueOnce(Response.json({ work: [], mail: [], assessedAt: "complete", incomplete: false }));
  vi.stubGlobal("fetch", fetcher);
  const { result, unmount } = renderHook(() => useTodayFocus("hidden-partial", "2026-11-09", "en", [source], true));
  try {
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(result.current.incomplete).toBe(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(result.current.result?.assessedAt).toBe("complete");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { unmount(); vi.restoreAllMocks(); vi.useRealTimers(); }
});
it("recovers from a timed-out request with a fresh abort signal", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockImplementationOnce((_input, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  })).mockResolvedValueOnce(Response.json({ work: [], mail: [], assessedAt: "after-timeout", incomplete: false }));
  vi.stubGlobal("fetch", fetcher);
  const { result, unmount } = renderHook(() => useTodayFocus("timeout-recovery", "2026-11-09", "en", [source], true));
  try {
    await act(() => vi.advanceTimersByTimeAsync(23300));
    expect(result.current.errorCode).toBe("timeout");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(result.current.result?.assessedAt).toBe("after-timeout");
    expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);
  } finally { unmount(); vi.useRealTimers(); }
});

it("retains only unchanged source decisions through unrelated changes and retry failures", async () => {
  const added = { ...source, key: "new-paper", id: "10000000-0000-4000-8000-000000000002" };
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ work: [], mail: [], assessedAt: "complete", incomplete: false }))
    .mockResolvedValue(Response.json({ code: "capacity_wait" }, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  const { result, rerender } = renderHook(({ sources, day, locale }) => useTodayFocus("revision-coverage", day, locale, sources, true), {
    initialProps: { sources: [source], day: "2026-11-09", locale: "en" },
  });
  await waitFor(() => expect(result.current.result?.assessedAt).toBe("complete"));
  rerender({ sources: [added, source], day: "2026-11-09", locale: "en" });
  expect(result.current.result?.work).toEqual([]);
  expect(result.current.reviewedSources).toEqual([source]);
  await waitFor(() => expect(result.current.failed).toBe(true));
  expect(result.current.result?.assessedAt).toBe("complete");
  expect(result.current.reviewedSources).toEqual([source]);
  rerender({ sources: [{ ...source, version: "v2" }], day: "2026-11-09", locale: "en" });
  expect(result.current.result).toBeUndefined();
  rerender({ sources: [source], day: "2026-11-10", locale: "en" });
  expect(result.current.result).toBeUndefined();
  rerender({ sources: [source], day: "2026-11-09", locale: "ja" });
  expect(result.current.result).toBeUndefined();
});
it("keeps selected unchanged rows but drops old reasons for changed revisions", async () => {
  const other = { ...source, key: "other", id: "10000000-0000-4000-8000-000000000003" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({
    work: [{ key: source.key, reason: "Stable reason" }, { key: other.key, reason: "Old reason" }], mail: [], assessedAt: "complete", incomplete: false,
  })).mockImplementation(() => new Promise(() => {})));
  const { result, rerender } = renderHook(({ sources }) => useTodayFocus("selected-revision-coverage", "2026-11-09", "en", sources, true), { initialProps: { sources: [source, other] } });
  await waitFor(() => expect(result.current.result?.assessedAt).toBe("complete"));
  rerender({ sources: [source, { ...other, version: "v2" }] });
  expect(result.current.result?.work).toEqual([{ key: source.key, reason: "Stable reason" }]);
  expect(result.current.reviewedSources).toEqual([source]);
});

it("persists today_focus across hook remounts via sessionStorage within 30 minutes and bypasses on refreshVersion", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-11-25T00:00:00Z"));
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      work: [{ key: source.key, reason: "Persisted focus" }], mail: [], assessedAt: "persisted", incomplete: false,
    }));
    vi.stubGlobal("fetch", fetcher);

    const first = renderHook(() => useTodayFocus("persist-owner", "2026-11-25", "en", [source], true, 0));
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(first.result.current.result?.assessedAt).toBe("persisted");
    expect(fetcher).toHaveBeenCalledTimes(1);
    first.unmount();

    // Advance 20 minutes (within 30m TTL) and remount: should serve from sessionStorage without fetching.
    vi.advanceTimersByTime(20 * 60 * 1000);
    const second = renderHook(({ refresh }) => useTodayFocus("persist-owner", "2026-11-25", "en", [source], true, refresh), { initialProps: { refresh: 0 } });
    expect(second.result.current.result?.assessedAt).toBe("persisted");
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Explicit refreshVersion bump on mounted hook should bypass cache and fetch fresh data.
    second.rerender({ refresh: 1 });
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(fetcher).toHaveBeenCalledTimes(2);
    second.unmount();
  } finally {
    vi.useRealTimers();
  }
});