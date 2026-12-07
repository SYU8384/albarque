/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RecurringTask } from "@/lib/recurring-tasks";
import { useRecurringTaskEditor } from "./use-recurring-task-editor";

it("ignores an older refresh resolving after a save", async () => {
  const task: RecurringTask = {
    id: "saved", title: "Saved task", query: "Recurring query", source: "web",
    revision: 1, paused: false, time_zone: "UTC", local_time: "09:00", weekdays: [1],
    next_due_at: "2026-12-07T09:00:00Z", requested_at: null,
  };
  const empty = { enabled: true, tasks: [] };
  const refresh = Promise.withResolvers<typeof empty>();
  const save = Promise.withResolvers<{ tasks: RecurringTask[] }>();
  const api = {
    list: vi.fn((_signal?: AbortSignal) => Promise.resolve(empty)).mockImplementationOnce(async () => empty)
      .mockImplementationOnce(() => refresh.promise),
    change: vi.fn(() => save.promise),
  };
  const { result } = renderHook(() => useRecurringTaskEditor(api));
  await waitFor(() => expect(result.current.loaded).toBe(true));
  act(() => {
    result.current.startCreate();
    void result.current.refresh();
  });
  const signal = api.list.mock.calls[1][0];
  act(() => { void result.current.submit(); });
  expect(signal?.aborted).toBe(true);
  expect(result.current.pending).toBe(true);
  await act(async () => { save.resolve({ tasks: [task] }); });
  await act(async () => { refresh.resolve(empty); });
  expect(result.current.tasks).toEqual([task]);
  expect(result.current.current?.id).toBe(task.id);
  expect(result.current.form).toBeUndefined();
});
