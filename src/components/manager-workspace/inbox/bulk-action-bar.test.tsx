import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { InboxBulkActionBar } from "./bulk-action-bar";
const base = { mailStatusFilter: ["suggestions"] as const, selectedCount: 2, matchingCount: 20, allMatchingSelected: false, busyAction: null, onSelectAllMatching: vi.fn(), onClear: vi.fn() };
it("moves explicit selections to the existing command behind a clear queue label", () => {
  const onAction = vi.fn();
  render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["fyi"]} selectionMode="ids" onAction={onAction}/></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Adjust status" }));
  expect(screen.queryByRole("menuitem", { name: "Needs action" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("menuitem", { name: "For review" }));
  expect(onAction).toHaveBeenCalledWith("move_important");
});
it("does not offer queue moves for an all-matching query selection", () => {
  render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="query" onAction={vi.fn()}/></NextIntlClientProvider>);
  expect(screen.queryByRole("button", { name: "Adjust status" })).not.toBeInTheDocument();
});
it("asks for a snooze time for selected conversations and unsnoozes at once in the Snoozed view", () => {
  const onAction = vi.fn(); const onSnooze = vi.fn();
  const { unmount } = render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="ids" snoozeAction="snooze" onSnooze={onSnooze} onAction={onAction}/></NextIntlClientProvider>);
  // Snooze is its own button beside Move, not an item inside Mark.
  fireEvent.click(screen.getByRole("button", { name: "Snooze…" }));
  expect(onSnooze).toHaveBeenCalledOnce();
  expect(onAction).not.toHaveBeenCalled();
  unmount();
  render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="ids" snoozeAction="unsnooze" onAction={onAction}/></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Unsnooze" }));
  expect(onAction).toHaveBeenCalledWith("unsnooze");
});
it("does not offer snooze for an all-matching query selection", () => {
  render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="query" snoozeAction="snooze" onSnooze={vi.fn()} onAction={vi.fn()}/></NextIntlClientProvider>);
  expect(screen.queryByRole("button", { name: "Snooze…" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Mark" }));
  expect(screen.queryByRole("menuitem", { name: "Snooze…" })).not.toBeInTheDocument();
});
it("offers bulk Mute right after Snooze, and Unmute when every selected conversation is muted", () => {
  const onAction = vi.fn();
  const { unmount } = render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="ids" snoozeAction="snooze" onSnooze={vi.fn()} muteAction="mute" onAction={onAction}/></NextIntlClientProvider>);
  // Mute is a button right after the Snooze button, not a Mark item.
  const buttons = screen.getAllByRole("button").map(button => button.textContent);
  expect(buttons.indexOf("Mute")).toBe(buttons.indexOf("Snooze…") + 1);
  fireEvent.click(screen.getByRole("button", { name: "Mark" }));
  expect(screen.queryByRole("menuitem", { name: "Mute" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  expect(onAction).toHaveBeenCalledWith("mute");
  unmount();
  render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="ids" muteAction="unmute" onAction={onAction}/></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
  expect(onAction).toHaveBeenCalledWith("unmute");
});
it("does not offer Mute without a mute action or for an all-matching selection", () => {
  const { unmount } = render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="ids" onAction={vi.fn()}/></NextIntlClientProvider>);
  expect(screen.queryByRole("button", { name: "Mute" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Mark" }));
  expect(screen.queryByRole("menuitem", { name: "Mute" })).not.toBeInTheDocument();
  unmount();
  render(<NextIntlClientProvider locale="en" messages={en}><InboxBulkActionBar {...base} mailStatusFilter={["suggestions"]} selectionMode="query" muteAction="mute" onAction={vi.fn()}/></NextIntlClientProvider>);
  expect(screen.queryByRole("button", { name: "Mute" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Mark" }));
  expect(screen.queryByRole("menuitem", { name: "Mute" })).not.toBeInTheDocument();
});
