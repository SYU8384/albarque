import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { initialWorkspace } from "@/lib/sample-workspace";
import { createWorkspacePersistence } from "@/lib/workspace-persistence";
import { loadStoredWorkspace } from "@/lib/workspace";
import { useWorkspacePersistence } from "./use-workspace-persistence";
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); window.localStorage.clear(); });
it("serializes only the latest of a burst of confirmed workspace snapshots", async () => {
  vi.useFakeTimers();
  const save = vi.fn(); const writer = createWorkspacePersistence("owner", save);
  for (let index = 0; index < 100; index++) writer.schedule({ ...initialWorkspace, settingsOpen: index === 99 });
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(50);
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ settingsOpen: true }), "owner");
});
it("flushes before page hide and keeps owners isolated across unmount", () => {
  vi.useFakeTimers();
  const first = renderHook(() => useWorkspacePersistence("first"));
  const second = renderHook(() => useWorkspacePersistence("second"));
  act(() => { first.result.current.schedule({ ...initialWorkspace, settingsOpen: true }); second.result.current.schedule(initialWorkspace); });
  window.dispatchEvent(new Event("pagehide"));
  expect(loadStoredWorkspace(initialWorkspace, "first").settingsOpen).toBe(true);
  expect(loadStoredWorkspace(initialWorkspace, "second").settingsOpen).toBe(false);
  first.unmount(); second.unmount();
});
it("flushes on unmount without relying on an outstanding timer", () => {
  vi.useFakeTimers();
  const view = renderHook(() => useWorkspacePersistence("owner"));
  act(() => view.result.current.schedule({ ...initialWorkspace, settingsOpen: true }));
  view.unmount();
  expect(loadStoredWorkspace(initialWorkspace, "owner").settingsOpen).toBe(true);
});
it("keeps cache quota failures from breaking confirmed server mutations", () => {
  const writer = createWorkspacePersistence("owner", () => { throw new Error("quota"); });
  writer.schedule(initialWorkspace);
  expect(writer.flush()).toBe(false);
});
