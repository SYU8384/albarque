import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAccountPlan } from "./use-account-plan";

afterEach(() => vi.unstubAllGlobals());
const plan = (tier: "free" | "pro") => ({ tier, source: "billing", status: "active", trialEndsAt: null });
const response = (tier: "free" | "pro") => new Response(JSON.stringify({ plan: plan(tier) }));

it("never invents Free while loading and clears the previous identity immediately", async () => {
  const requests: Array<(r: Response) => void> = [];
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => requests.push(resolve))));
  const { result, rerender } = renderHook(({ id }) => useAccountPlan(id), { initialProps: { id: "a" } });
  expect(result.current).toBeUndefined();
  await act(async () => requests[0](response("pro")));
  await waitFor(() => expect(result.current?.tier).toBe("pro"));
  rerender({ id: "b" });
  expect(result.current).toBeUndefined();
  await act(async () => requests[1](response("free")));
  await waitFor(() => expect(result.current?.tier).toBe("free"));
});

it("ignores an older focus response and hides stale status after a failed refresh", async () => {
  const requests: Array<(r: Response) => void> = [];
  const fetch = vi.fn(() => new Promise<Response>(resolve => requests.push(resolve)));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useAccountPlan("owner"));
  act(() => window.dispatchEvent(new Event("focus")));
  await act(async () => requests[1](response("free")));
  await act(async () => requests[0](response("pro")));
  expect(result.current?.tier).toBe("free");
  act(() => window.dispatchEvent(new Event("focus")));
  await act(async () => requests[2](new Response("", { status: 503 })));
  expect(result.current).toBeUndefined();
  expect(fetch).toHaveBeenCalledWith("/api/workspace/capabilities", expect.objectContaining({ cache: "no-store" }));
});
it("does not fetch or classify an unknown account", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useAccountPlan());
  expect(result.current).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});