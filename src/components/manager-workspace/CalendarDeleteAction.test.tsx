import { act, fireEvent, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { CalendarDeleteAction } from "./CalendarDeleteAction";

function setup(onDelete = vi.fn().mockResolvedValue({}), locale: "en" | "zh-CN" = "en") {
  const onDeleted = vi.fn();
  const view = renderWithIntl(<CalendarDeleteAction eventId="fixture-id" title="[TEMP TEST DELETE] calendar" locale={locale} onDelete={onDelete} onDeleted={onDeleted} />, { locale });
  return { onDelete, onDeleted, ...view };
}
describe("CalendarDeleteAction", () => {
  it("deletes only the confirmed ID and resets the editor after success", async () => {
    const { onDelete, onDeleted } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Delete event" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete event" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
    expect(onDelete).toHaveBeenCalledExactlyOnceWith("fixture-id");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("Escape cancels and restores focus without deleting", async () => {
    const { onDelete } = setup();
    const trigger = screen.getByRole("button", { name: "Delete event" });
    trigger.focus(); fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onDelete).not.toHaveBeenCalled();
  });
  it("keeps focus inside the modal", async () => {
    setup(); const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Delete event" }));
    const dialog = screen.getByRole("dialog");
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons[0]).toHaveFocus();
    await user.tab({ shift: true }); expect(buttons.at(-1)).toHaveFocus();
    await user.tab(); expect(buttons[0]).toHaveFocus();
  });
  it("prevents duplicate submits and cancellation while deletion is pending", async () => {
    let resolve!: () => void;
    const onDelete = vi.fn(() => new Promise<void>(done => { resolve = done; }));
    const { onDeleted } = setup(onDelete);
    fireEvent.click(screen.getByRole("button", { name: "Delete event" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Delete event" });
    fireEvent.click(confirm); fireEvent.click(confirm);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onDeleted).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("retains the event and allows retry after provider failure", async () => {
    const onDelete = vi.fn().mockRejectedValueOnce(new Error("Reconnect Google Calendar")).mockResolvedValueOnce({});
    const { onDeleted } = setup(onDelete);
    fireEvent.click(screen.getByRole("button", { name: "Delete event" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete event" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Reconnect Google Calendar");
    expect(onDeleted).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete event" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
    expect(onDelete).toHaveBeenCalledTimes(2);
  });
  it("offers Chinese confirmation and Cancel", () => {
    const { onDelete } = setup(undefined, "zh-CN");
    fireEvent.click(screen.getByRole("button", { name: "删除活动" }));
    const dialog = screen.getByRole("dialog", { name: "删除日历活动？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
