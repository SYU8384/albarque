import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useCategoryInterpretationLifecycle } from "./category-interpretation-lifecycle";

const compilingVersion = {
  id: "version-1",
  labelId: "label-1",
  definition: "GitHub mail",
  counterexamples: "",
  definitionHash: "hash",
  compilerVersion: 2,
  status: "compiling",
  previewStatus: "pending",
  previewTotal: 0,
  previewCompleted: 0,
  previewMatched: 0
};

function stubCompilingFetch() {
  return vi.fn(async () => new Response(JSON.stringify({
    preview: { version: compilingVersion, messages: [] }
  }), { status: 200 }));
}

describe("useCategoryInterpretationLifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", stubCompilingFetch());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function advancePolls(count: number) {
    for (let index = 0; index < count; index += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
    }
  }

  it("keeps polling past the soft delay and surfaces a stalled state at the hard bound", async () => {
    const { result } = renderHook(() => useCategoryInterpretationLifecycle());
    act(() => result.current.observe("label-1", "version-1"));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    await advancePolls(25);
    expect(result.current.delayed).toBe(true);
    expect(result.current.stalled).toBe(false);

    await advancePolls(85);
    expect(result.current.stalled).toBe(true);
    expect(result.current.delayed).toBe(false);

    const callsAtStall = vi.mocked(fetch).mock.calls.length;
    await advancePolls(5);
    expect(vi.mocked(fetch).mock.calls.length).toBe(callsAtStall);
  });

  it("resumes polling when the user keeps checking after a stall", async () => {
    const { result } = renderHook(() => useCategoryInterpretationLifecycle());
    act(() => result.current.observe("label-1", "version-1"));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    await advancePolls(110);
    expect(result.current.stalled).toBe(true);

    act(() => result.current.keepChecking());
    expect(result.current.stalled).toBe(false);
    expect(result.current.delayed).toBe(false);

    await advancePolls(1);
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0);
    expect(result.current.stalled).toBe(false);
  });
});
