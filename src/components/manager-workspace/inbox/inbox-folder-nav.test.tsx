import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EmailLabelWithCounts } from "@/lib/types";
import { renderWithIntl } from "../../../../tests/utils/renderWithIntl";
import { draggedMessageIds, InboxFolderNav, INBOX_MESSAGE_DRAG_TYPE, nextFolderSelection } from "./inbox-folder-nav";

function label(index: number, overrides: Partial<EmailLabelWithCounts> = {}): EmailLabelWithCounts {
  return { id: `label-${index}`, slug: `cat-${index}`, name: `Category ${index}`, kind: "custom", status: "active", isPinned: false, isHidden: false,
    counts: { total: index, unread: index }, ...overrides } as EmailLabelWithCounts;
}

function renderNav(labels: EmailLabelWithCounts[], overrides: Partial<Parameters<typeof InboxFolderNav>[0]> = {}) {
  const props = {
    statuses: [], categories: [], labels, counts: null, openCounts: null,
    onStatuses: vi.fn(), onCategories: vi.fn(), onIntent: vi.fn(), onManage: vi.fn(), onCreate: vi.fn(), onPin: vi.fn(),
    pendingPinIds: new Set<string>(), onDropMessages: vi.fn(), ...overrides,
  };
  renderWithIntl(<InboxFolderNav {...props} />, { locale: "en" });
  return props;
}

describe("sidebar folder selection", () => {
  it("shows only the clicked entry, clears it on a second click, and combines with Ctrl or ⌘", () => {
    expect(nextFolderSelection(["a", "b"], "c", false)).toEqual(["c"]);
    expect(nextFolderSelection(["c"], "c", false)).toEqual([]);
    expect(nextFolderSelection(["a"], "c", true)).toEqual(["a", "c"]);
    expect(nextFolderSelection(["a", "c"], "c", true)).toEqual(["a", "!c"]);
  });

  it("reads only Inbox row drags", () => {
    const transfer = (types: string[], data: string) => ({ types, getData: () => data });
    expect(draggedMessageIds(transfer([INBOX_MESSAGE_DRAG_TYPE], JSON.stringify(["m1", 2, "m2"])))).toEqual(["m1", "m2"]);
    expect(draggedMessageIds(transfer(["text/plain"], "m1"))).toEqual([]);
    expect(draggedMessageIds(transfer([INBOX_MESSAGE_DRAG_TYPE], "{"))).toEqual([]);
  });
});

describe("InboxFolderNav", () => {
  it("lists pinned categories first, hides the rest behind Show all, and filters a long list", () => {
    const labels = Array.from({ length: 12 }, (_, index) => label(index + 1, { isPinned: index === 4 }));
    renderNav(labels);
    expect(screen.getByRole("button", { name: "Category 5" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Category 1" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show all 12 categories" }));
    expect(screen.getByRole("button", { name: "Category 12" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a category" }), { target: { value: "gory 11" } });
    expect(screen.getByRole("button", { name: "Category 11" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Category 12" })).not.toBeInTheDocument();
  });

  it("selects a category and adds dropped emails to it", () => {
    const labels = [label(1), label(2)];
    const props = renderNav(labels);
    const target = screen.getByRole("button", { name: "Category 2" });
    fireEvent.click(target);
    expect(props.onCategories).toHaveBeenCalledWith(["cat-2"]);
    const dataTransfer = { types: [INBOX_MESSAGE_DRAG_TYPE], getData: () => JSON.stringify(["m1"]), dropEffect: "none" };
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(props.onDropMessages).toHaveBeenCalledWith(labels[1], ["m1"]);
  });

  it("selects a mail status", () => {
    const props = renderNav([]);
    fireEvent.click(screen.getByRole("button", { name: "For review" }));
    expect(props.onStatuses).toHaveBeenCalledWith(["important"]);
    expect(screen.getByText("No categories yet")).toBeInTheDocument();
  });
});
