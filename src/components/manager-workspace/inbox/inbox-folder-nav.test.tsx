import { act, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailLabelWithCounts } from "@/lib/types";
import { renderWithIntl } from "../../../../tests/utils/renderWithIntl";
import { resetSortingPreferencesForTests, setInboxOnlyView, setLeftOutOfInbox } from "@/components/chrome/sidebar-inbox-slot";
import { draggedMessageIds, InboxFolderNav, INBOX_MESSAGE_DRAG_TYPE, nextFolderSelection, toggleFolderExclusion, toggleFolderInclusion } from "./inbox-folder-nav";
import { categoryPicksAsSlugs, withInboxLeaveOuts } from "./inbox-filter-params";

beforeEach(() => {
  window.localStorage.clear();
  resetSortingPreferencesForTests();
});

function label(index: number, overrides: Partial<EmailLabelWithCounts> = {}): EmailLabelWithCounts {
  return { id: `label-${index}`, slug: `cat-${index}`, name: `Category ${index}`, kind: "custom", status: "active", isPinned: false, isHidden: false,
    counts: { total: index, unread: index }, ...overrides } as EmailLabelWithCounts;
}

function renderNav(labels: EmailLabelWithCounts[], overrides: Partial<Parameters<typeof InboxFolderNav>[0]> = {}) {
  const props = {
    statuses: [], categories: [], labels, counts: null, openCounts: null,
    onStatuses: vi.fn(), onCategories: vi.fn(), onIntent: vi.fn(), onManage: vi.fn(), onCreate: vi.fn(), onPin: vi.fn(),
    pendingPinIds: new Set<string>(), onDropMessages: vi.fn(), onOnly: vi.fn(), onBack: vi.fn(), ...overrides,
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

  it("adds with the box and filters out from the menu", () => {
    expect(toggleFolderInclusion(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleFolderInclusion(["a", "b"], "b")).toEqual(["a"]);
    expect(toggleFolderInclusion(["!b"], "b")).toEqual(["b"]);
    expect(toggleFolderExclusion(["a", "b"], "b")).toEqual(["a", "!b"]);
    expect(toggleFolderExclusion(["!b"], "b")).toEqual([]);
  });

  it("leaves statuses out of the plain Inbox only, and hidden categories out of every selection that doesn't name them", () => {
    const leftOut = new Set(["status:fyi", "category:news"]);
    expect(withInboxLeaveOuts([], [], leftOut)).toEqual({ statuses: ["!fyi"], categories: ["!news"] });
    expect(withInboxLeaveOuts(["fyi"], [], leftOut)).toEqual({ statuses: ["fyi"], categories: ["!news"] });
    expect(withInboxLeaveOuts([], ["work"], leftOut)).toEqual({ statuses: [], categories: ["work", "!news"] });
    expect(withInboxLeaveOuts([], ["news"], leftOut)).toEqual({ statuses: [], categories: ["news"] });
    expect(withInboxLeaveOuts([], ["!news"], leftOut)).toEqual({ statuses: [], categories: ["!news"] });
    expect(withInboxLeaveOuts([], [], leftOut, true)).toEqual({ statuses: [], categories: [] });
    // Hidden categories never fall off the query when picks fill the 16 a selection allows.
    const picks = Array.from({ length: 16 }, (_, index) => "!pick-" + index);
    const manyHidden = new Set(Array.from({ length: 30 }, (_, index) => `category:hidden-${index}`));
    expect(withInboxLeaveOuts([], picks, manyHidden).categories).toHaveLength(46);
    const everyStatus = new Set(["status:suggestions", "status:important", "status:fyi", "status:done"]);
    expect(withInboxLeaveOuts([], [], everyStatus)).toEqual({ statuses: [], categories: [] });
  });

  it("writes category ids as slugs, so a hidden category picked by id stays picked", () => {
    const labels = [{ id: "11111111-1111-4111-8111-111111111111", slug: "news" }];
    const picks = categoryPicksAsSlugs(["11111111-1111-4111-8111-111111111111", "!other"], labels);
    expect(picks).toEqual(["news", "!other"]);
    expect(withInboxLeaveOuts([], picks, new Set(["category:news"])).categories).toEqual(["news", "!other"]);
    const unchanged = ["work"];
    expect(categoryPicksAsSlugs(unchanged, labels)).toBe(unchanged);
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

  it("adds a status beside the picked one with its box, and resets a section without moving anything", () => {
    const props = renderNav([label(1)], { statuses: ["suggestions"], categories: [] });
    expect(screen.getByRole("checkbox", { name: "Stop showing Needs action" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Also show For review" }));
    expect(props.onStatuses).toHaveBeenCalledWith(["suggestions", "important"]);
    fireEvent.click(screen.getByRole("button", { name: "Show all: Mail status" }));
    expect(props.onStatuses).toHaveBeenCalledWith([]);
    expect(screen.queryByRole("button", { name: "Show all: Categories" })).not.toBeInTheDocument();
  });

  it("hides a status from the sidebar from its menu and shows it again from Hidden", () => {
    renderNav([]);
    fireEvent.contextMenu(screen.getByRole("button", { name: "FYI" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide from the sidebar" }));
    expect(screen.queryByRole("button", { name: "FYI" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hidden (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Show FYI in the sidebar again" }));
    expect(screen.getByRole("button", { name: "FYI" })).toBeInTheDocument();
  });

  it("hides a category from the Inbox into the Hidden group, where it can still be opened and shown again", () => {
    const props = renderNav([label(1), label(2)]);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Category 2" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide from the Inbox" }));
    expect(screen.queryByRole("button", { name: "Category 2" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hidden (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Category 2" }));
    expect(props.onCategories).toHaveBeenCalledWith(["cat-2"]);
    fireEvent.click(screen.getByRole("button", { name: "Show Category 2 in the Inbox again" }));
    expect(screen.queryByRole("button", { name: "Hidden (1)" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Category 2" })).toBeInTheDocument();
  });

  it("counts a category hidden from the sidebar before as hidden from the Inbox", () => {
    window.localStorage.setItem("albarque.sidebar.hiddenSorting", "category:cat-1");
    renderNav([label(1)]);
    expect(screen.getByRole("button", { name: "Hidden (1)" })).toBeInTheDocument();
  });

  it("shows one category by itself on a double-click, with the picks from before the first click", () => {
    const props = renderNav([label(1), label(2)], { statuses: ["suggestions"], categories: ["cat-1"] });
    const target = screen.getByRole("button", { name: "Category 2" });
    fireEvent.click(target, { detail: 1 });
    fireEvent.click(target, { detail: 2 });
    fireEvent.doubleClick(target);
    expect(props.onCategories).toHaveBeenCalledTimes(1);
    expect(props.onOnly).toHaveBeenCalledWith("cat-2", { statuses: ["suggestions"], categories: ["cat-1"] }, true);
  });

  it("keeps the rows of the picks from before only this, so nothing moves", () => {
    const labels = [label(1, { isPinned: true }), label(2), label(3)];
    setInboxOnlyView({ category: "cat-1", before: { statuses: [], categories: ["cat-3"] }, accountKey: "" });
    renderNav(labels, { categories: ["cat-1"], onlyCategory: "cat-1" });
    expect(screen.getByRole("button", { name: "Category 3" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Category 2" })).not.toBeInTheDocument();
  });

  it("keeps an unpinned category's row through a slow double-click that starts by unpicking it", () => {
    vi.useFakeTimers();
    try {
      const labels = [label(1, { isPinned: true }), label(2), label(3)];
      const onOnly = vi.fn();
      function Stateful() {
        const [categories, setCategories] = useState<string[]>(["cat-3"]);
        return <InboxFolderNav statuses={[]} categories={categories} labels={labels} counts={null} openCounts={null}
          onStatuses={vi.fn()} onCategories={setCategories} onIntent={vi.fn()} onManage={vi.fn()} onCreate={vi.fn()} onPin={vi.fn()}
          pendingPinIds={new Set<string>()} onOnly={onOnly} onBack={vi.fn()} />;
      }
      renderWithIntl(<Stateful />, { locale: "en" });
      fireEvent.click(screen.getByRole("button", { name: "Category 3" }), { detail: 1 });
      expect(screen.getByRole("button", { name: "Category 3" })).toHaveAttribute("aria-pressed", "false");
      // A slow second click, well past the old 600 ms window, still reaches the row.
      act(() => { vi.advanceTimersByTime(1500); });
      fireEvent.click(screen.getByRole("button", { name: "Category 3" }), { detail: 2 });
      fireEvent.doubleClick(screen.getByRole("button", { name: "Category 3" }));
      // Back returns to the picks from before the first click, not the empty ones after it.
      expect(onOnly).toHaveBeenCalledWith("cat-3", { statuses: [], categories: ["cat-3"] }, true);
      // A plain click that unpicks keeps the row only until the pointer leaves it.
      fireEvent.click(screen.getByRole("button", { name: "Category 3" }), { detail: 1 });
      expect(screen.getByRole("button", { name: "Category 3" })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(screen.getByRole("button", { name: "Category 3" }), { detail: 1 });
      fireEvent.pointerLeave(screen.getByRole("button", { name: "Category 3" }).closest(".om-inbox-folder-row")!);
      expect(screen.queryByRole("button", { name: "Category 3" })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes back from only this with the heading button, Esc, or another double-click, without moving the heading", () => {
    const props = renderNav([label(1), label(2)], { categories: ["cat-2"], onlyCategory: "cat-2" });
    expect(screen.queryByRole("button", { name: "Show all: Categories" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to my filters" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.doubleClick(screen.getByRole("button", { name: "Category 2" }));
    expect(props.onBack).toHaveBeenCalledTimes(3);
    expect(props.onOnly).not.toHaveBeenCalled();
  });

  it("marks entries left out of the Inbox and offers to show them again", () => {
    setLeftOutOfInbox("status:fyi", true);
    renderNav([]);
    const fyi = screen.getByRole("button", { name: "FYI" });
    expect(fyi).toHaveAccessibleDescription(expect.stringContaining("Left out of the Inbox"));
    fireEvent.contextMenu(fyi);
    fireEvent.click(screen.getByRole("menuitem", { name: "Show in the Inbox again" }));
    expect(screen.getByRole("button", { name: "FYI" })).not.toHaveAccessibleDescription(expect.stringContaining("Left out"));
  });
});
