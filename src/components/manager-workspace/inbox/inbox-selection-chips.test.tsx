import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import messages from "../../../../messages/en.json";
import type { EmailLabelWithCounts, InboxViewCounts } from "@/lib/types";
import { cycleInboxChip } from "./inbox-filter-params";
import { InboxSelectionChips } from "./inbox-selection-chips";

const github = {
  id: "github", slug: "github", name: "GitHub", kind: "custom", isPinned: true, showInUnfilteredInbox: true,
  counts: { unread: 9 },
} as EmailLabelWithCounts;

function Fixture({ counts = null, openCounts, label = github, onIntent = vi.fn() }: {
  counts?: InboxViewCounts | null;
  openCounts?: InboxViewCounts | null;
  label?: EmailLabelWithCounts;
  onIntent?: (statuses: string[], categories: string[]) => void;
} = {}) {
  const [statuses, setStatuses] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  return <InboxSelectionChips statuses={statuses} categories={categories} labels={[label, { ...github, id: "operations", slug: "operations", name: "Operations", kind: "system_topic" }]} counts={counts} openCounts={openCounts}
    onStatus={value => setStatuses(current => cycleInboxChip(current, value))}
    onCategory={value => setCategories(current => cycleInboxChip(current, value))}
    onIntent={onIntent} pendingPinIds={new Set()}
    onClearStatus={() => setStatuses([])} onClearCategories={() => setCategories([])} onPin={vi.fn()} onManage={vi.fn()} />;
}

describe("Inbox selection chips", () => {
  it("shows open Needs action conversations, read or unread, with a dot when some are unread", () => {
    const counts = { suggestions: 0, important: 2, waiting: 0, fyi: 1, done: 0, spam: 0, trash: 0 };
    const openCounts = { ...counts, suggestions: 5, important: 7 };
    const view = render(<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC"><Fixture counts={counts} openCounts={openCounts} /></NextIntlClientProvider>);
    const needsAction = screen.getByRole("button", { name: "Needs action" });
    expect(needsAction).toHaveTextContent("5");
    expect(needsAction).toHaveAccessibleDescription(expect.stringContaining("5 open, 0 unread"));
    expect(within(needsAction).queryByTestId("chip-unread-dot")).toBeNull();
    // Other statuses keep their unread counts.
    expect(screen.getByRole("button", { name: "For review" })).toHaveTextContent("2");
    view.unmount();

    render(<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC"><Fixture counts={{ ...counts, suggestions: 2 }} openCounts={openCounts} /></NextIntlClientProvider>);
    const unread = screen.getByRole("button", { name: "Needs action" });
    expect(unread).toHaveAccessibleDescription(expect.stringContaining("5 open, 2 unread"));
    expect(within(unread).getByTestId("chip-unread-dot")).toBeInTheDocument();
  });

  it("caps both count displays at 999+ and retains their exact unread counts", () => {
    const counts = { suggestions: 1, important: 999, waiting: 1, fyi: 999, done: 0, spam: 0, trash: 0 };
    const label = { ...github, counts: { ...github.counts, unread: 1250 } };
    render(<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC"><Fixture counts={counts} label={label} /></NextIntlClientProvider>);
    const important = screen.getByRole("button", { name: "For review" });
    expect(important).toHaveTextContent("999");
    expect(important).not.toHaveTextContent("999+");
    for (const [name, count] of [["FYI", 1000], ["GitHub", 1250]] as const) {
      const chip = screen.getByRole("button", { name });
      expect(chip).toHaveTextContent("999+");
      expect(chip).toHaveAccessibleDescription(expect.stringContaining(`${count} unread`));
    }
  });

  it("warms the next selection without applying it", () => {
    const onIntent = vi.fn();
    render(<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC"><Fixture onIntent={onIntent} /></NextIntlClientProvider>);
    const fyi = screen.getByRole("button", { name: "FYI" });
    const category = screen.getByRole("button", { name: "GitHub" });
    fireEvent.click(fyi);
    fireEvent.pointerEnter(category);
    expect(onIntent).toHaveBeenLastCalledWith(["fyi"], ["github"]);
    expect(category).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(category);
    fireEvent.focus(fyi);
    expect(onIntent).toHaveBeenLastCalledWith(["!fyi"], ["github"]);
    expect(fyi).toHaveAttribute("aria-pressed", "true");
  });

  it("cycles statuses and categories independently", () => {
    render(<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC"><Fixture /></NextIntlClientProvider>);
    const trigger = screen.getByRole("button", { name: "All categories" });
    fireEvent.click(trigger);
    const categoryOptions = within(screen.getByRole("group", { name: "All categories" }));
    expect(categoryOptions.getByRole("button", { name: "GitHub" })).toBeInTheDocument();
    const pin = categoryOptions.getByRole("button", { name: "Pin GitHub" });
    expect(pin).toHaveAttribute("aria-pressed", "true");
    expect(pin).toHaveTextContent("Pinned");
    expect(pin).toHaveAccessibleDescription(/shortcut above/);
    expect(screen.queryByRole("button", { name: "Operations" })).not.toBeInTheDocument();
    fireEvent.keyDown(categoryOptions.getByRole("button", { name: "GitHub" }), { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    const status = within(screen.getByRole("group", { name: "Mail status" }));
    const fyi = status.getByRole("button", { name: "FYI" });
    const important = status.getByRole("button", { name: "For review" });
    const category = within(screen.getByRole("group", { name: "Categories" }));
    const githubChip = category.getByRole("button", { name: "GitHub" });
    fireEvent.click(fyi);
    fireEvent.click(important);
    fireEvent.click(fyi);
    fireEvent.click(githubChip);
    fireEvent.click(githubChip);
    expect(fyi).toHaveAttribute("data-selection", "exclude");
    expect(important).toHaveAttribute("data-selection", "include");
    expect(githubChip).toHaveAttribute("data-selection", "exclude");
    fireEvent.click(fyi);
    expect(fyi).toHaveAttribute("data-selection", "neutral");
  });
});
