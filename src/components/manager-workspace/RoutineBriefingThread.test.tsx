import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { ChatSurface } from "@/components/manager-desk/chat-surface";
import type { ChatMessage } from "@/lib/types";

const message = (id: string, generatedAt: string): ChatMessage => ({ id, role: "assistant", body: id, briefing: { routineRunId: id, reportId: id, report: { title: `Briefing ${id}`, generatedAt, overview: `Summary ${id}`, windowLabel: "Since last run", groups: [] } } });
const messages = [message("old", "2026-10-16T23:30:00Z"), { id: "question", role: "user" as const, body: "Keep my question" }, message("new", "2026-10-17T01:30:00Z"), message("missing", "")];
const props = { assistantName: "Mina", busy: false, input: "", messages, onboardingChecklistCollapsed: true, onboardingTodos: [], showSetupGuideButtonGlow: false, status: "", onAsk: vi.fn(), onChecklistCollapse: vi.fn(), onChecklistItemClick: vi.fn(), onChecklistReopen: vi.fn(), onInput: vi.fn(), onInlineMessageAction: vi.fn() };
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("routine briefing presentation", () => {
  it("opens the newest run at its start, folds history, and retains questions", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-17T03:00:00Z"));
    const scrollTo = vi.fn(); Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
    const { container, rerender } = renderWithIntl(<ChatSurface {...props} routineBriefing={{ id: "r", timeZone: "Asia/Tokyo" }} />);
    expect(screen.getByRole("heading", { name: "Briefing new" })).toBeVisible();
    expect(screen.getByText("Email coverage: Since last run")).toBeVisible();
    expect(screen.getByText("Keep my question")).toBeVisible();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(screen.queryByRole("heading", { name: "Briefing old" })).toBeNull();
    scrollTo.mockClear();
    fireEvent.click(screen.getByText("Earlier briefings"));
    await waitFor(() => expect(screen.getByText("Briefing old")).toBeVisible());
    expect(container.querySelectorAll(".manager-briefing-history-run time")[0]).toHaveTextContent("Today");
    fireEvent.click(screen.getByText("Briefing old"));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Briefing old" })).toBeVisible());
    expect(screen.getByText("Date unavailable")).toBeVisible();
    expect(scrollTo).not.toHaveBeenCalled();
    // Loading/failure messages and composer edits must not move the reader.
    rerender(<ChatSurface {...props} input="unsent" messages={[...messages, { id: "generating", role: "assistant", body: "Generating" }]} routineBriefing={{ id: "r", timeZone: "Asia/Tokyo" }} />);
    expect(scrollTo).not.toHaveBeenCalled();
    rerender(<ChatSurface {...props} status="Run failed" routineBriefing={{ id: "r", timeZone: "Asia/Tokyo" }} />);
    expect(scrollTo).not.toHaveBeenCalled();
    rerender(<ChatSurface {...props} messages={[...messages, message("fresh", "2026-10-17T02:30:00Z")]} routineBriefing={{ id: "r", timeZone: "Asia/Tokyo" }} />);
    expect(container.querySelector("[data-latest-briefing]")).toHaveAttribute("data-latest-briefing", "fresh");
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
  it("keeps ordinary chat's bottom scrolling and report metadata", () => {
    const scrollTo = vi.fn(); Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
    renderWithIntl(<ChatSurface {...props} />);
    expect(screen.getByRole("heading", { name: "Briefing old" })).toBeVisible();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(screen.queryByText("Earlier briefings")).toBeNull();
  });
  it("labels yesterday and missing dates in Chinese, with no false Today label", () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-18T03:00:00Z"));
    renderWithIntl(<ChatSurface {...props} messages={[message("old", "2026-10-17T01:00:00Z")]} routineBriefing={{ id: "r", timeZone: "Asia/Tokyo" }} />, { locale: "zh-CN" });
    expect(screen.getByText(/^昨天/)).toBeVisible();
    expect(screen.queryByText(/^今天/)).toBeNull();
    expect(screen.getByText("邮件范围: Since last run")).toBeVisible();
  });
});
