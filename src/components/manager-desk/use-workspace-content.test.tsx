import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { initialWorkspace } from "@/lib/sample-workspace";
import { useWorkspaceContent } from "./use-workspace-content";
const content = { notes: [], noteFolders: [], memoryCandidates: [], memoryFacts: [], chatMessages: [], sessionItems: {} };
afterEach(() => vi.unstubAllGlobals());
it("waits for startup and coalesces consumers into one content request", async () => {
  let resolve!: (response: Response) => void;
  const fetchMock = vi.fn(() => new Promise<Response>(done => { resolve = done; }));
  vi.stubGlobal("fetch", fetchMock);
  const setWorkspace = vi.fn();
  const { result, rerender } = renderHook(({ enabled }) => useWorkspaceContent("owner", initialWorkspace, enabled, setWorkspace), { initialProps: { enabled: false } });
  await act(async () => { await result.current.ensure(); });
  expect(fetchMock).not.toHaveBeenCalled();
  rerender({ enabled: true });
  let first!: Promise<void>, second!: Promise<void>;
  act(() => { first = result.current.ensure(); second = result.current.ensure(); });
  expect(first).toBe(second);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(Response.json({ ownerId: "owner", content })); await first; });
  expect(result.current.state).toBe("loaded");
  expect(setWorkspace).toHaveBeenCalledOnce();
});
it("exposes a failed load for explicit retry", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ ownerId: "owner", error: "failed" }, { status: 500 })).mockResolvedValueOnce(Response.json({ ownerId: "owner", content }));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useWorkspaceContent("owner", initialWorkspace, true, vi.fn()));
  await act(async () => { await expect(result.current.ensure()).rejects.toThrow("failed"); });
  expect(result.current.state).toBe("failed");
  await act(async () => { await result.current.ensure(); });
  expect(result.current.state).toBe("loaded");
});
it("fences an earlier owner response after account change", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(done => { resolve = done; })));
  const setWorkspace = vi.fn();
  const { result, rerender } = renderHook(({ userId }) => useWorkspaceContent(userId, initialWorkspace, true, setWorkspace), { initialProps: { userId: "old" } });
  let request!: Promise<void>;
  act(() => { request = result.current.ensure(); });
  rerender({ userId: "new" });
  await act(async () => { resolve(Response.json({ ownerId: "owner", content })); await request; });
  expect(result.current.state).toBe("pending");
  expect(setWorkspace).not.toHaveBeenCalled();
});

it("does not publish a partial or mismatched content response as an empty workspace", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ownerId: "owner", content: { notes: [] } })));
  const setWorkspace = vi.fn();
  const { result } = renderHook(() => useWorkspaceContent("owner", initialWorkspace, true, setWorkspace));
  await act(async () => { await expect(result.current.ensure()).rejects.toThrow("Could not load page content"); });
  expect(result.current.state).toBe("failed");
  expect(setWorkspace).not.toHaveBeenCalled();
});

it("rejects content returned for a different signed-in owner", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ownerId: "another-owner", content })));
  const setWorkspace = vi.fn();
  const { result } = renderHook(() => useWorkspaceContent("owner", initialWorkspace, true, setWorkspace));
  await act(async () => { await expect(result.current.ensure()).rejects.toThrow("workspace owner"); });
  expect(setWorkspace).not.toHaveBeenCalled();
  expect(result.current.state).toBe("failed");
});
