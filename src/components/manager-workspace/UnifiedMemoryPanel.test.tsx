import React from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalMemoryEntry } from "@/lib/types";
import { clearClientResourceCacheForUser } from "@/lib/client-resource-cache";
import { UnifiedMemoryPanel } from "./UnifiedMemoryPanel";

const navigationMocks = vi.hoisted(() => ({ replace: vi.fn(), search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/knowledge",
  useRouter: () => ({ replace: navigationMocks.replace }),
  useSearchParams: () => new URLSearchParams(navigationMocks.search),
}));

const activeEntry: CanonicalMemoryEntry = {
  id: "memory-1",
  section: "preferences",
  topicTitle: "Weekly updates",
  topicKey: "weekly updates",
  revision: 1,
  bodyMd: "Prefers concise weekly updates.",
  normalizedKey: "prefers-concise-weekly-updates",
  status: "active",
  confidence: "high",
  sensitivity: "normal",
  sourceType: "manual",
  sourceLabel: "Added by you",
  reason: "",
  createdBy: "user",
  firstObservedAt: "2026-07-10T00:00:00.000Z",
  lastObservedAt: "2026-07-10T00:00:00.000Z",
  lastReviewedAt: "2026-07-10T00:00:00.000Z",
  createdAt: "2026-07-10T00:00:00.000Z",
  updatedAt: "2026-07-10T00:00:00.000Z",
};

const dashboard = {
  memoryAutoMode: "suggest_only" as const,
  topics: [activeEntry],
  suggestions: [],
  events: [],
  sections: [
    {
      section: "preferences",
      label: "Preferences",
      entries: [activeEntry],
    },
  ],
  archived: [],
  deleted: [],
  recentlyAdded: [activeEntry],
  workingNotes: [],
};
const fetchMock = vi.fn();
const scrollIntoViewMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("UnifiedMemoryPanel", () => {
  beforeEach(() => {
    clearClientResourceCacheForUser("memory-panel");
    scrollIntoViewMock.mockReset();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoViewMock,
    });
    window.history.replaceState(null, "", "/knowledge");
    navigationMocks.replace.mockReset();
    navigationMocks.search = "";
    fetchMock.mockReset();
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/memory" && !init?.method)
          return Promise.resolve(jsonResponse({ dashboard }));
        if (url === "/api/memory/compose")
          return Promise.resolve(
            jsonResponse({
              message: "Updated Musical interests.",
              changes: [
                {
                  id: "memory-2",
                  title: "Musical interests",
                  undo: { status: "deleted" },
                },
              ],
            }),
          );
        if (url.startsWith("/api/memory/entries/"))
          return Promise.resolve(jsonResponse({ entry: activeEntry }));
        if (url === "/api/workspace") return Promise.resolve(jsonResponse({}));
        return Promise.resolve(jsonResponse({}));
      },
    );
  });

  it("renders memory as a structured document grouped by personal sections", async () => {
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    const memory = await screen.findByLabelText("Memory");
    expect(
      within(memory).getByRole("heading", { name: "Preferences" }),
    ).toBeInTheDocument();
    expect(
      within(memory).getByRole("heading", { name: "Weekly updates" }),
    ).toBeInTheDocument();
    expect(
      within(memory).getByText("Prefers concise weekly updates."),
    ).toBeInTheDocument();
    expect(
      within(memory).queryByRole("button", {
        name: /Edit memory|Archive memory|Delete memory/,
      }),
    ).not.toBeInTheDocument();
  });

  it("shows an empty state when no memory topics exist", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/memory")
        return Promise.resolve(
          jsonResponse({
            dashboard: { ...dashboard, topics: [], sections: [] },
          }),
        );
      return Promise.resolve(jsonResponse({}));
    });
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    expect(await screen.findByText("Nothing saved yet")).toBeInTheDocument();
    expect(
      screen.queryByText("Organizing your saved memory"),
    ).not.toBeInTheDocument();
  });

  it("keeps direct-update feedback beside the composer and highlights the saved topic", async () => {
    const changedEntry: CanonicalMemoryEntry = {
      ...activeEntry,
      id: "memory-2",
      topicTitle: "Musical interests",
      bodyMd: "Enjoys playing violin and guitar.",
    };
    const changedDashboard = {
      ...dashboard,
      topics: [...(dashboard.topics ?? []), changedEntry],
      sections: dashboard.sections.map((section) => ({
        ...section,
        entries: [...section.entries, changedEntry],
      })),
    };
    let memoryLoads = 0;
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/memory" && !init?.method) {
          memoryLoads += 1;
          return Promise.resolve(
            jsonResponse({
              dashboard: memoryLoads === 1 ? dashboard : changedDashboard,
            }),
          );
        }
        if (url === "/api/memory/compose")
          return Promise.resolve(
            jsonResponse({
              message: "Updated Musical interests.",
              changes: [
                {
                  id: "memory-2",
                  title: "Musical interests",
                  undo: { status: "deleted" },
                },
              ],
            }),
          );
        if (url.startsWith("/api/memory/entries/"))
          return Promise.resolve(jsonResponse({ entry: changedEntry }));
        return Promise.resolve(jsonResponse({}));
      },
    );

    const user = userEvent.setup();
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    const memory = await screen.findByLabelText("Memory");
    const composer = within(memory)
      .getByRole("textbox", { name: "Update memory" })
      .closest("form");
    expect(composer).not.toBeNull();
    if (!composer) throw new Error("Memory composer was not rendered.");

    await user.type(
      within(composer).getByRole("textbox", { name: "Update memory" }),
      "I enjoy playing violin and guitar.",
    );
    await user.click(
      within(composer).getByRole("button", { name: "Update memory" }),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/memory/compose",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            instruction: "I enjoy playing violin and guitar.",
          }),
        }),
      ),
    );

    const feedback = await within(composer).findByRole("status");
    expect(feedback).toHaveTextContent("Updated Musical interests.");
    expect(
      within(composer).getByRole("button", { name: "Undo" }),
    ).toBeVisible();
    const changedTopic = document.getElementById("memory-topic-memory-2");
    expect(changedTopic).toHaveClass("om-memory-topic-highlighted");

    await user.click(
      within(composer).getByRole("button", { name: "View change" }),
    );
    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "center",
    });
    expect(document.activeElement).toBe(changedTopic);

    await user.click(within(composer).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/memory/entries/memory-2",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ status: "deleted" }),
        }),
      ),
    );
  });

  it("does not offer View change when a saved memory was removed", async () => {
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/memory" && !init?.method)
          return Promise.resolve(jsonResponse({ dashboard }));
        if (url === "/api/memory/compose")
          return Promise.resolve(
            jsonResponse({
              message: "Forgot your old location.",
              changes: [
                {
                  id: "memory-removed",
                  title: "Old location",
                  undo: { status: "active" },
                },
              ],
            }),
          );
        return Promise.resolve(jsonResponse({}));
      },
    );

    const user = userEvent.setup();
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    const composer = (
      await screen.findByRole("textbox", { name: "Update memory" })
    ).closest("form");
    expect(composer).not.toBeNull();
    if (!composer) throw new Error("Memory composer was not rendered.");

    await user.type(
      within(composer).getByRole("textbox", { name: "Update memory" }),
      "Forget my old location.",
    );
    await user.click(
      within(composer).getByRole("button", { name: "Update memory" }),
    );

    const feedback = await within(composer).findByRole("status");
    expect(feedback).toHaveTextContent("Forgot your old location.");
    expect(
      within(composer).queryByRole("button", { name: "View change" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the three automatic-memory choices clear and actionable", async () => {
    const user = userEvent.setup();
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    const memory = await screen.findByLabelText("Memory");
    await user.click(
      within(memory).getByRole("button", { name: "Memory options" }),
    );
    expect(
      within(memory).getByRole("button", {
        name: /Remember automatically Automatically remember/,
      }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      within(memory).getByRole("button", { name: /Ask before saving/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(
      within(memory).getByRole("button", { name: /Off No automatic/ }),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/workspace",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ settings: { memoryAutoMode: "off" } }),
        }),
      ),
    );
  });

  it("opens Review suggestions within the Memory tab from a deep link", async () => {
    navigationMocks.search = "view=memory&memoryView=review";
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    expect(
      await screen.findByRole("heading", { name: "Needs your input" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Suggested updates from your manager."),
    ).toBeInTheDocument();
  });

  it("restores an earlier topic version from page-level history", async () => {
    const user = userEvent.setup();
    navigationMocks.search = "view=memory&memoryView=history";
    const historyDashboard = {
      ...dashboard,
      events: [
        {
          id: "event-1",
          entryId: "memory-1",
          eventType: "updated",
          before: {
            bodyMd: "Prefers concise updates.",
            topicTitle: "Updates",
            section: "preferences",
            status: "active",
          },
          after: {
            bodyMd: "Prefers concise weekly updates.",
            topicTitle: "Weekly updates",
            section: "durable_memory",
            status: "active",
          },
          reason: "",
          source: "memory",
          createdAt: "2026-07-10T00:00:00.000Z",
        },
      ],
    };
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/memory" && !init?.method)
          return Promise.resolve(jsonResponse({ dashboard: historyDashboard }));
        if (url === "/api/memory/entries/memory-1")
          return Promise.resolve(jsonResponse({ entry: activeEntry }));
        return Promise.resolve(jsonResponse({}));
      },
    );
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/memory/entries/memory-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            bodyMd: "Prefers concise updates.",
            topicTitle: "Updates",
            section: "preferences",
            status: "active",
          }),
        }),
      ),
    );
  });
  it("keeps every Memory page visible in the tab strip", async () => {
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    const tabs = await screen.findByRole("tablist", { name: "Memory views" });
    expect(within(tabs).getAllByRole("tab")).toHaveLength(3);
    expect(
      within(tabs).getByRole("tab", { name: /Notebook 1/ }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(tabs).getByRole("tab", { name: /Needs your input 0/ }),
    ).toBeVisible();
    expect(
      within(tabs).getByRole("tab", { name: /History 0/ }),
    ).toBeVisible();
  });

  it("refreshes the review queue immediately after remembering a suggestion", async () => {
    navigationMocks.search = "view=memory&memoryView=review";
    const suggestion: CanonicalMemoryEntry = {
      ...activeEntry,
      id: "suggestion-1",
      topicTitle: "Travel preference",
      bodyMd: "Prefers train travel when practical.",
      status: "suggested",
    };
    const reviewDashboard = { ...dashboard, suggestions: [suggestion] };
    const resolvedDashboard = {
      ...dashboard,
      topics: [...dashboard.topics, { ...suggestion, status: "active" }],
      suggestions: [],
    };
    let memoryLoads = 0;
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/memory" && !init?.method) {
          memoryLoads += 1;
          return Promise.resolve(
            jsonResponse({
              dashboard:
                memoryLoads === 1 ? reviewDashboard : resolvedDashboard,
            }),
          );
        }
        if (url === "/api/memory/entries/suggestion-1")
          return Promise.resolve(
            jsonResponse({ entry: { ...suggestion, status: "active" } }),
          );
        return Promise.resolve(jsonResponse({}));
      },
    );

    const user = userEvent.setup();
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Remember" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/memory/entries/suggestion-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ status: "active", expectedRevision: 1 }),
        }),
      ),
    );
    expect(
      await screen.findByText("Nothing waiting for review"),
    ).toBeInTheDocument();
    expect(memoryLoads).toBe(2);
  });

  it("lets a user revise a suggestion, cancel safely, and save the revision", async () => {
    navigationMocks.search = "view=memory&memoryView=review";
    const suggestion: CanonicalMemoryEntry = {
      ...activeEntry,
      id: "suggestion-2",
      topicTitle: "Weekly update preference",
      bodyMd: "Prefers weekly updates.",
      status: "suggested",
    };
    const reviewDashboard = { ...dashboard, suggestions: [suggestion] };
    const resolvedDashboard = { ...dashboard, suggestions: [] };
    let memoryLoads = 0;
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/memory" && !init?.method) {
          memoryLoads += 1;
          return Promise.resolve(
            jsonResponse({
              dashboard:
                memoryLoads === 1 ? reviewDashboard : resolvedDashboard,
            }),
          );
        }
        if (url === "/api/memory/entries/suggestion-2")
          return Promise.resolve(
            jsonResponse({ entry: { ...suggestion, status: "active" } }),
          );
        return Promise.resolve(jsonResponse({}));
      },
    );

    const user = userEvent.setup();
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Revise" }));
    const editor = screen.getByRole("textbox", { name: "Revised memory" });
    expect(editor).toHaveValue("Prefers weekly updates.");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("textbox", { name: "Revised memory" }),
    ).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/memory/entries/suggestion-2",
      expect.anything(),
    );

    await user.click(screen.getByRole("button", { name: "Revise" }));
    const revisedEditor = screen.getByRole("textbox", {
      name: "Revised memory",
    });
    await user.clear(revisedEditor);
    await user.type(revisedEditor, "Prefers concise weekly project updates.");
    await user.click(screen.getByRole("button", { name: "Save to memory" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/memory/entries/suggestion-2",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            bodyMd: "Prefers concise weekly project updates.",
            status: "active",
            expectedRevision: 1,
          }),
        }),
      ),
    );
    expect(
      await screen.findByText("Nothing waiting for review"),
    ).toBeInTheDocument();
  });

  it("keeps a failed revision open with its draft and a clear error", async () => {
    navigationMocks.search = "view=memory&memoryView=review";
    const suggestion: CanonicalMemoryEntry = {
      ...activeEntry,
      id: "suggestion-3",
      bodyMd: "Prefers concise updates.",
      status: "suggested",
    };
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/memory" && !init?.method)
          return Promise.resolve(
            jsonResponse({
              dashboard: { ...dashboard, suggestions: [suggestion] },
            }),
          );
        if (url === "/api/memory/entries/suggestion-3")
          return Promise.resolve(
            jsonResponse({ error: "Memory could not be saved." }, 500),
          );
        return Promise.resolve(jsonResponse({}));
      },
    );

    const user = userEvent.setup();
    renderWithIntl(<UnifiedMemoryPanel />, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Revise" }));
    const editor = screen.getByRole("textbox", { name: "Revised memory" });
    await user.clear(editor);
    await user.type(editor, "Prefers a concise Monday update.");
    await user.click(screen.getByRole("button", { name: "Save to memory" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Memory could not be saved.",
    );
    expect(
      screen.getByRole("textbox", { name: "Revised memory" }),
    ).toHaveValue("Prefers a concise Monday update.");
  });
});
