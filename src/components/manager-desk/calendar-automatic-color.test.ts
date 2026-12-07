import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useCalendarWorkflow } from "./use-record-form-workflows";
import { applyWorkspaceMutationToRows } from "@/lib/server/workspace-mutation-store";
describe("automatic local calendar colors", () => {
  it("creates automatic events without a fixed color and persists their null override", async () => {
    const persistWorkspaceMutation = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useCalendarWorkflow({ persistWorkspaceMutation, setAgentStatus: vi.fn() } as never));
    expect(result.current.calendarForm.colorId).toBe("");
    act(() => result.current.setCalendarForm({ ...result.current.calendarForm, title: "Dentist appointment" }));
    await act(async () => result.current.createCalendarItem());
    const command = persistWorkspaceMutation.mock.calls[0][0];
    expect(command.mutation.calendarItem.colorId).toBe("");
    const rows = applyWorkspaceMutationToRows("owner", command.mutation);
    expect(rows.row).toMatchObject({ color_id: null });
  });
  it("preserves an existing manual color until Automatic explicitly clears it", async () => {
    const persistWorkspaceMutation = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useCalendarWorkflow({ persistWorkspaceMutation, setAgentStatus: vi.fn() } as never));
    act(() => result.current.editCalendarItem({ id: "event", title: "Dentist appointment", kind: "other", startsAt: "2026-10-14T09:00:00Z", updatedAt: "2026-10-14T08:00:00Z", colorId: "11" }));
    expect(result.current.calendarForm.colorId).toBe("11");
    act(() => result.current.setCalendarForm({ ...result.current.calendarForm, colorId: "" }));
    await act(async () => result.current.createCalendarItem());
    const command = JSON.parse(JSON.stringify(persistWorkspaceMutation.mock.calls[0][0]));
    expect(command.mutation.patch.colorId).toBe("");
    expect(applyWorkspaceMutationToRows("owner", command.mutation).row).toMatchObject({ color_id: null });
    const untouched = applyWorkspaceMutationToRows("owner", { ...command.mutation, patch: { title: "Updated title" } });
    expect(untouched.row).not.toHaveProperty("color_id");
  });
});
it("saves the same default start and end that a new manual form displays", async () => {
 const persistWorkspaceMutation = vi.fn().mockResolvedValue(undefined);
 const { result } = renderHook(() => useCalendarWorkflow({ persistWorkspaceMutation, setAgentStatus: vi.fn() } as never));
 act(() => result.current.startNewCalendarItem());
 const startsAt = result.current.calendarForm.startsAt, endsAt = result.current.calendarForm.endsAt;
 expect(Date.parse(endsAt) - Date.parse(startsAt)).toBe(3600000);
 act(() => result.current.setCalendarForm({ ...result.current.calendarForm, title: "Manual event" }));
 await act(async () => result.current.createCalendarItem());
 expect(persistWorkspaceMutation.mock.calls[0][0].mutation.calendarItem).toMatchObject({ startsAt, endsAt });
});
