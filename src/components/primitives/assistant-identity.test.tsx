import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AssistantIdentityProvider } from "./assistant-identity";
import { ProjectChat } from "../manager-workspace/ProjectChat";
import { CalendarChat } from "../manager-workspace/CalendarChat";
import { TodayChat } from "../today/TodayChat";
import { renderWithIntl, type IntlLocale } from "../../../tests/utils/renderWithIntl";
import { calendarSchemePreset } from "@/lib/calendar-scheme";
import { DEFAULT_GOOGLE_EVENT_COLORS } from "@/lib/google-calendar-colors";
import type { WorkspacePlan } from "@/lib/types";
const fetcher = vi.fn();
beforeEach(() => { sessionStorage.clear(); fetcher.mockReset().mockResolvedValue(Response.json({ messages: [], run: null, updates: [], context: null })); vi.stubGlobal("fetch", fetcher); });
it.each([
  ["en", "Chat with Ren", "Message Ren"], ["zh-CN", "与 Ren 聊聊", "给 Ren 留言"], ["ja", "Ren と話す", "Ren にメッセージ"],
] as const)("uses the configured identity on all three surfaces in %s", async (locale: IntlLocale, label, message) => {
  const project = { id: "10000000-0000-4000-8000-000000000001", title: "Project context", milestones: [] } as unknown as WorkspacePlan;
  renderWithIntl(<AssistantIdentityProvider name="Ren"><ProjectChat project={project} onState={() => {}} onUpdated={() => {}} /><CalendarChat scheme={calendarSchemePreset("simple")} eventColors={DEFAULT_GOOGLE_EVENT_COLORS} existing={[]} /><TodayChat owner="owner" day="2026-11-07" sources={[]} onUpdated={() => {}} /></AssistantIdentityProvider>, { locale });
  await act(async () => {});
  const triggers = screen.getAllByRole("button", { name: label });
  expect(triggers).toHaveLength(3);
  for (const trigger of triggers) {
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Ren" })).toHaveAttribute("aria-modal", "false");
    expect(screen.getByRole("textbox", { name: message })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
  }
  expect(fetcher.mock.calls.every(([, options]) => !options?.method || options.method === "GET")).toBe(true);
  vi.unstubAllGlobals();
});
