import { useContext, useEffect, useState } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { initialWorkspace } from "@/lib/sample-workspace";
import type {
  InboxMessageListItem,
  ReviewPacketSummary,
} from "@/lib/types";
import {
  ManagerWorkspaceContext,
  type ManagerWorkspaceValue,
} from "../manager-workspace/ManagerWorkspaceProvider";
import { emptyInboxCounts } from "../manager-workspace/inbox-cache";
import { ToastProvider } from "@/components/primitives/Toast";
import { TodayUnseenCountContext } from "./today-projection-context";
import { TodayProjectionRunner } from "./today-projection-host";
import { TodayProjectionProvider } from "./today-projection-provider";
import { applyWorkspaceMutationResult } from "@/lib/workspace-mutations";
import { clearClientResourceCacheForUser } from "@/lib/client-resource-cache";
import { GlobalTodaySurface } from "./GlobalTodaySurface";

vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

// The nav badge reads this count from the projection host. Echo it as an event so tests can follow it over time.
const todayUnreadEvent = "test:today-unseen";
function BadgeEcho() {
  const badge = useContext(TodayUnseenCountContext);
  useEffect(() => { if (badge) window.dispatchEvent(new CustomEvent(todayUnreadEvent, { detail: badge })); }, [badge]);
  return null;
}
/** Today as the app mounts it: under a projection host that also feeds the nav badge. */
function Today({ active = true }: { active?: boolean }) {
  return <TodayProjectionProvider runner={TodayProjectionRunner} control={{ open: active }}><BadgeEcho /><GlobalTodaySurface active={active} /></TodayProjectionProvider>;
}

const updateFixtures = new Map<string, import("@/lib/types").ChatMessage>();
function response(body: unknown, status = 200) {
  for(const message of (body as {messages?:import("@/lib/types").ChatMessage[]})?.messages??[])if(message.updateFinding||message.calendarGap||message.proactive)updateFixtures.set(message.id,message);
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const proposal = {
  id: "proposal-1",
  title: "Save follow-up task",
  summary: "Summary",
  reason: "Reason",
  source: { type: "manual" },
  status: "pending",
  updatedAt: new Date().toISOString(),
  mutations: [{ id: "mutation-1", kind: "create_plan", title: "Save follow-up task" }],
  selectedMutationIds: ["mutation-1"],
  dependencies: [],
  canApproveSelected: true,
} as ReviewPacketSummary;

const email: InboxMessageListItem = {
  id: "mail-1",
  sender: "Professor Chen",
  fromEmail: "chen@example.edu",
  subject: "Question about deadline",
  preview: "Could you send the draft?",
  cardPreview: "Could you send the draft?",
  receivedAt: new Date().toISOString(),
  workflowState: "suggestions",
  attachments: [],
  recipients: [],
  cardContentFlags: [],
  verificationMatched: false,
  recommendedAction: "reply",
  urgencyReasons: [],
  managerSentence: "",
  replyState: "none",
  workState: "none",
  linkedRecordCount: 0,
  triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 },
};

function managerValue(overrides: Partial<ManagerWorkspaceValue> = {}) {
  const start = new Date();
  const workspace = {
    ...initialWorkspace,
    tasks: [],
    calendarItems: [
      {
        id: "calendar-1",
        title: "Research sync",
        kind: "call",
        startsAt: new Date(start.getFullYear(), start.getMonth(), start.getDate(), 13).toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  };
  return {
    userId: "user-1",
    assistantName: "Mina",
    workspace,
    loadedWorkspace: workspace,
    setWorkHelpRequest: vi.fn(),
    updateWorkspaceState: vi.fn(),
    persistWorkspaceMutation: vi.fn(),
    ...overrides,
  } as unknown as ManagerWorkspaceValue;
}

function futureGap(sourceId: string, title: string) {
  return { sourceId, sourceVersion: "v1", event: {
    title, startsAt: new Date(Date.now() + 2 * 86400000).toISOString(), timeZone: "UTC", location: "Campus",
  } };
}

function successResponse(url: string) {
  if (url === "/api/workspace/capabilities?workflow=chat") return response({ ai: { available: true, permitted: true, runtimeAvailable: true, workflowReady: true, reason: "available" } });
  if(url.startsWith("/api/today/conversation?")){
    const params=new URL(url,"https://fixture.invalid").searchParams,id=params.get("id")!,kind=params.get("kind");
    if(kind==="update")return response({conversationId:"updates-conversation",message:updateFixtures.get(id),standalone:false});
    return response({conversationId:"review-"+id,standalone:true,...(kind==="proposal"?{proposalId:id}:{}),message:{id:"review-seed-"+id,role:"assistant",body:kind==="proposal"?proposal.summary:"Review this email.",todayReview:{kind,id,sourceIds:[email.id]},citations:[{id:email.id,label:"Read source email",sourceType:"email",excerpt:"",capturedAt:new Date().toISOString()}]}});
  }
  if(url.startsWith("/api/manager/conversations/review-"))return response({messages:[]});
  if (url === "/api/email/messages/mail-1") return response({ message: { ...email, bodyText: "Original email body", attachments: [], recipients: [], thread: [] } });
  if (url === "/api/today/completed-requests") return response({ requests: [] });
  if (url.startsWith("/api/email/messages?")) return response({ messages: [email], counts: { ...emptyInboxCounts(), suggestions: 1 } });
  if (url === "/api/approvals/proposal/proposal-1") return response({ item: { id: proposal.id, kind: "proposal", title: proposal.title, status: "pending", view: "suggested", updated_at: proposal.updatedAt }, proposal });
  if (url.startsWith("/api/manager/updates/action-state?")) return response({actions:[],hiddenMessageIds:[]});
  if (url === "/api/review") return response({ packets: [proposal] });
  if (url === "/api/projects/attention") return response({ projects: [{
    id: "project-1",
    title: "Submit research proposal",
    kind: "other",
    status: "active",
    goalIds: [],
    summary: "",
    updatedAt: new Date().toISOString(),
    handoff: { state: "your_turn", status: "The proposal needs your revision.", nextStep: "Upload the revised draft.", sourceIds: ["mail-1"] },
    milestones: [],
  }] });
  if (url === "/api/manager/updates/calendar-gaps?urgent=true") return response({ gaps: [] });
  if (url.startsWith("/api/manager/updates?")) {
    return response({
      conversationId: "updates-conversation",
      paused: false,
      readAt: new Date(Date.now() - 60_000).toISOString(),
      unread: 1,
      dismissedEventIds: [],
      available: true,
    });
  }
  if (url.startsWith("/api/manager/updates/history")) {
    return response({
      messages: [
        {
          id: "update-1",
          role: "assistant",
          body: "",
          createdAt: new Date().toISOString(),
          calendarGap: futureGap("future-appointment-email", "Collaborator appointment"),
          updateFinding: {
            id: "finding-1",
            summary: "Your collaborator replied",
            significance: "The requested feedback is ready.",
            nextStep: "Review the response.",
            urgent: false,
            sources: [],
          },
        },
      ],
    });
  }
  if (url.startsWith("/api/calendar/google?")) {
    const start = new Date();
    return response({
      connected: true,
      events: [
        {
          id: "google-1",
          title: "Mentor call",
          startsAt: new Date(start.getFullYear(), start.getMonth(), start.getDate(), 15).toISOString(),
          allDay: false,
          albarqueEvent: false,
        },
      ],
    });
  }
  return response({ error: `Unexpected URL: ${url}` }, 404);
}

function renderToday(manager = managerValue(), locale: "en" | "zh-CN" | "ja" = "en") {
  return renderWithIntl(
    <ManagerWorkspaceContext.Provider value={manager}>
      <ToastProvider><Today /></ToastProvider>
    </ManagerWorkspaceContext.Provider>,
    { locale },
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 9, 12));
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  window.history.replaceState(null, "", "/today");
  window.localStorage.clear();
  clearClientResourceCacheForUser("user-1");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Stripe confirmation in From Mina", () => {
  const title = "Review Stripe’s open task and provide the requested identity document.";
  const confirmationId = "stripe-confirmation";
  const receiptBody = "Thank you for providing additional information. You can view completed tasks in your Dashboard.";

  function fixture(completedAt = new Date().toISOString()) {
    let completed = false;
    const original: InboxMessageListItem = {
      ...email, id: "stripe-request", subject: "Review your Stripe task", sender: "Stripe",
      fromEmail: "notifications@stripe.com", receivedAt: new Date(2026, 10, 9, 10).toISOString(),
      workflowState: "important", recommendedAction: "create_work",
      triage: { ...email.triage, queue: "to_do", priority: "high", dueAt: "2026-11-12", suggestedAction: title },
    };
    const request = { id: original.id, title, queue: "to_do", confirmationId, completedAt, updatedAt: completedAt,
      reason: "Closed automatically: a later email from the same sender: Stripe confirmed it received the information." };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/today/completed-requests") return response({ requests: completed ? [request] : [] });
      if (url === "/api/email/messages/stripe-request/triage") {
        expect(JSON.parse(String(init?.body))).toMatchObject({ disposition: "inbox", queue: "to_do", expectedUpdatedAt: completedAt });
        completed = false;
        return response({ message: original });
      }
      if (url.startsWith("/api/email/messages/" + confirmationId)) {
        return response({ message: { ...original, id: confirmationId, subject: "Thank you for providing additional information",
          bodyText: receiptBody, attachments: [], recipients: [], thread: [] } });
      }
      // The open snapshot deliberately lags the completion read.
      if (url.startsWith("/api/email/messages?")) return response({ messages: [original] });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    return {
      fetchMock,
      async complete() {
        completed = true;
        await act(async () => window.dispatchEvent(new Event("email-conversation-changed")));
      },
    };
  }

  it("strikes through the task, removes its open count, opens the exact receipt and undoes completion", async () => {
    const { complete, fetchMock } = fixture();
    renderToday();
    const feed = await screen.findByRole("region", { name: "From Mina" });
    expect(await within(feed).findByRole("tab", { name: "Tasks 1" })).toBeInTheDocument();
    await complete();
    expect(await within(feed).findByText(title, { selector: "s" })).toBeInTheDocument();
    expect(within(feed).getByRole("tab", { name: "Tasks 0" })).toBeInTheDocument();
    expect(within(feed).getByText("Completed today · Moves to Done tomorrow")).toBeInTheDocument();
    const link = within(feed).getByRole("link", { name: "View confirmation" });
    expect(link).toHaveAttribute("href", "/inbox?message=" + confirmationId);
    await userEvent.click(link);
    const dialog = await screen.findByRole("dialog", { name: "Email" });
    // The reader loads lazily; on a busy machine that takes longer than the default second.
    expect(await within(dialog).findByText(receiptBody, {}, { timeout: 10_000 })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await userEvent.click(within(feed).getByRole("button", { name: "Undo" }));
    expect(await within(feed).findByRole("tab", { name: "Tasks 1" })).toBeInTheDocument();
    expect(within(feed).queryByText(title, { selector: "s" })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/email/messages/stripe-request/triage", expect.objectContaining({ method: "PATCH" }));
  }, 20_000);

  it("keeps completion out of Today’s Done view until local midnight, then shows it only there", async () => {
    const { complete } = fixture();
    const mounted = renderToday();
    await complete();
    expect(await screen.findByText(title, { selector: "s" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: /^Done$/ }));
    expect(await screen.findByRole("heading", { name: "Completed items" })).toBeInTheDocument();
    expect(screen.queryByText(title)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Back to Today" }));
    expect(await screen.findByText(title, { selector: "s" })).toBeInTheDocument();
    await act(async () => {
      vi.setSystemTime(new Date(2026, 10, 10, 0));
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(screen.queryByText(title)).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: /^Done 1$/ })).toBeInTheDocument();
    mounted.unmount();
    window.history.replaceState(null, "", "/today?view=done");
    renderToday();
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View confirmation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reopen" })).toBeInTheDocument();
  });
});

it("counts only relevant note attachments in the Today email row", async () => {
  const request = {
    ...email,
    attachments: [
      { id: "contract", filename: "contract.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 120 },
      { id: "signature", filename: "image001.png", contentType: "image/png", size: 10, contentId: "signature" },
    ],
    triage: { ...email.triage, suggestedAction: "Check the attachment before replying." },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).startsWith("/api/email/messages?")
    ? response({ messages: [request], counts: { ...emptyInboxCounts(), suggestions: 1 } })
    : successResponse(String(input))));
  renderToday();
  const feed = await screen.findByRole("region", { name: "From Mina" });
  expect(await within(feed).findByText("1 attachment")).toBeVisible();
  expect(within(feed).queryByText(/Professor Chen/)).not.toBeInTheDocument();
});

it("surfaces older Prescott schedule corrections and supported color mismatches under Conflicts", async () => {
  const createdAt = new Date(Date.now() - 8 * 86400000).toISOString();
  const startsAt = new Date(Date.now() + 2 * 86400000).toISOString();
  const summary = "Six Thursday Prescott zemi entries are still on your calendar.";
  const events = [{ id: "google:thursday", title: "Prescott seminar", startsAt }];
  const colorDates = [5, 2, 4].map(days => new Date(Date.now() + days * 86400000));
  const colorSummary = "“Prescott joint seminar” uses a different color from your calendar scheme.";
  const dateLabel = (date: Date, detailed = false) => new Intl.DateTimeFormat("en", {
    month: "short", day: "numeric", ...(date.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
    ...(detailed ? { hour: "numeric", minute: "2-digit" } : {}),
  }).format(date);
  const base = { role: "assistant", createdAt };
  const finding = { significance: "", nextStep: "", urgent: false, sources: [] };
  const messages = [
    { ...base, id: "prescott", body: summary, updateFinding: { ...finding, id: "zemi-review", summary,
      calendarReview: { key: "prescott-seminar", occurrences: events } } },
    ...colorDates.map((date, index) => ({
      ...base, id: "color-" + index, body: "A repetitive summary.", updateFinding: {
        ...finding, id: "color-review-" + index, summary: "A repetitive summary.",
        calendarComparison: { kind: "color", key: "calendar-color-" + index, suggestedColorId: "3",
          events: [{ id: "google:tuesday-" + index, title: "Prescott joint seminar", startsAt: date.toISOString() }] },
      },
    })),
    { ...base, id: "old", body: "An old conflict was resolved.", updateFinding: { ...finding, id: "resolved", summary: "An old conflict was resolved.",
      calendarReview: { key: "resolved", occurrences: events }, dismissed: true } },
  ];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/manager/updates/history")) return response({ messages, conversationId: "updates-conversation", readAt: "1970-01-01", nextCursor: null });
    // The grouped color review revalidates each finding through the review route before showing its date.
    if (url.startsWith("/api/manager/updates/calendar-review?")) {
      const index = Number(new URL(url, "https://fixture.invalid").searchParams.get("id")!.split("-").at(-1));
      return response({ revision: "revision-" + index, dismissed: false, comparison: {
        kind: "color", key: "calendar-color-" + index, suggestedColorId: "3", suggestedColorName: "Grape",
        suggestedCategory: "Work & study", matchedKeyword: "seminar",
        events: [{ id: "google:tuesday-" + index, title: "Prescott joint seminar", startsAt: colorDates[index].toISOString(), allDay: false, canEdit: true }],
      } });
    }
    return successResponse(url);
  }));
  renderToday();
  await userEvent.click(await screen.findByRole("tab", { name: "Conflicts 2" }));
  const panel = screen.getByRole("tabpanel", { name: "Conflicts 2" });
  expect(within(panel).getByText(summary)).toBeVisible();
  expect(within(panel).getByText(colorSummary)).toBeVisible();
  const sorted = [...colorDates].sort((a, b) => a.getTime() - b.getTime());
  expect(within(panel).getByText(new Intl.ListFormat("en").format(sorted.map(date => dateLabel(date))))).toBeVisible();
  expect(within(panel).queryByText("An old conflict was resolved.")).not.toBeInTheDocument();
  await userEvent.click(within(panel).getByRole("button", { name: /Prescott joint seminar/ }));
  const dialog = await screen.findByRole("dialog", { name: "Prescott joint seminar" });
  // Each date is a selectable event in the group, labelled with its own date and time.
  const eventLabel = (date: Date) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(date)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s/g, "\\s");
  for (const date of sorted) expect(await within(dialog).findByRole("checkbox", { name: new RegExp("Prescott joint seminar\\s+" + eventLabel(date)) })).toBeVisible();
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(sorted.length);
});


describe("GlobalTodaySurface", () => {
  it("shows due manual email tasks and leaves AI idle for Free accounts", async () => {
    const manager = managerValue();
    manager.workspace.tasks = [
      { id: "manual-due", title: "Follow up: Venue confirmation", owner: "user", status: "open",
        deadlineDate: "2000-01-01", sourceEmailMessageId: "mail-1", updatedAt: new Date().toISOString() },
      { id: "manual-future", title: "Future manual task", status: "open",
        deadlineDate: "2099-01-01", updatedAt: new Date().toISOString() },
    ];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/api/workspace/capabilities")) return response({ ai: {
        available: false, permitted: false, workflowReady: false, reason: "upgrade_required",
      } });
      if (url === "/api/tasks/manual-due") return response({ taskNote: null });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday(manager);
    await userEvent.click(await screen.findByText("Follow up: Venue confirmation"));
    expect(screen.getByRole("link", { name: "Open original email" })).toHaveAttribute("href", "/inbox?message=mail-1");
    expect(screen.queryByText("Future manual task")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/today/focus")).toBe(false);
  });

  it.each(["unread", "read", "grouped", "failure"])("marks To review mail read on explicit open: %s", async mode => {
    const unreadEmail = { ...email, isUnread: mode !== "read", ...(mode === "grouped" ? { deliveryCopies: [{ id: email.id, isUnread: true }, { id: "mail-copy", isUnread: true }] } : {}) };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) return response({ messages: [unreadEmail], counts: { ...emptyInboxCounts(), suggestions: 1 } });
      if (url === "/api/email/messages/mail-1") return response({ message: { ...unreadEmail, bodyText: "Original email body", attachments: [], recipients: [], thread: [] } });
      if (url.endsWith("/open")) return mode === "failure" ? response({ error: "Unavailable" }, 503) : response({ openedAt: new Date().toISOString() });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday();
    const section = await screen.findByRole("region", { name: "From Mina" });
    const row = await within(section).findByText(email.subject);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/open"))).toBe(false);
    await userEvent.click(row);
    const dialog = await screen.findByRole("dialog", { name: email.subject });
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/open"))).toBe(false);
    await userEvent.click(within(dialog).getByText("1 source email"));
    await userEvent.click(within(dialog.querySelector(".om-update-note-sources li")!).getByRole("button"));
    expect(await within(dialog).findByText("Original email body")).toBeInTheDocument();
    if (mode === "read") {
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/open"))).toHaveLength(0);
    } else {
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/email/messages/mail-1/open", { method: "POST" }));
      if (mode === "grouped") await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/email/messages/mail-copy/open", { method: "POST" }));
      if (mode === "failure") expect(await screen.findByText("Could not mark email as read. Try opening it again.")).toBeInTheDocument();
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/open"))).toHaveLength(mode === "grouped" ? 2 : 1);
    }
  });

  it("switches days in the pinned header and loads both local days without source labels", async () => {
    const tomorrow = new Date(2026, 10, 10, 10);
    const fetchMock = vi.fn(async (input: string | URL | Request) => String(input).startsWith("/api/calendar/google?")
      ? response({ events: [{ id: "tomorrow", title: "Tomorrow meeting", startsAt: tomorrow.toISOString(), allDay: false }] })
      : successResponse(String(input)));
    vi.stubGlobal("fetch", fetchMock);
    renderToday();
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    const schedule = screen.getByRole("region", { name: "Schedule" });
    const switcher = within(schedule).getByRole("group", { name: "Schedule day" });
    expect(switcher.closest("header")).not.toBeNull();
    expect(within(switcher).getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(switcher).getByRole("button", { name: "Tomorrow" }));
    expect(within(schedule).getByText("Tomorrow meeting")).toBeInTheDocument();
    expect(within(schedule).queryByText("Research sync")).not.toBeInTheDocument();
    expect(schedule.querySelector(".om-today-row-label")).toBeNull();
    const request = fetchMock.mock.calls.find(([url]) => String(url).startsWith("/api/calendar/google?"))!;
    const params = new URL(String(request[0]), "http://localhost").searchParams;
    expect(params.get("timeMin")).toBe(new Date(2026, 10, 9).toISOString());
    expect(params.get("timeMax")).toBe(new Date(2026, 10, 11).toISOString());
    await userEvent.click(within(schedule).getByText("Tomorrow meeting"));
    expect(screen.getByRole("dialog", { name: "Calendar event" })).toBeInTheDocument();
  });

  it.each(["finished", "ongoing", "future", "all-day", "failure"])("uses the evening default with %s events", async kind => {
    vi.setSystemTime(new Date(2026, 10, 9, 19));
    const startsAt = new Date(2026, 10, 9, kind === "future" ? 20 : 18).toISOString();
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => String(input).startsWith("/api/calendar/google?")
      ? kind === "failure" ? response({ error: "offline" }, 503) : response({ events: [{
        id: "evening", title: "Evening commitment", startsAt,
        endsAt: new Date(2026, 10, 9, kind === "finished" ? 19 : 21).toISOString(), allDay: kind === "all-day",
      }] }) : successResponse(String(input))));
    renderToday();
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    const schedule = screen.getByRole("region", { name: "Schedule" });
    expect(within(schedule).getByRole("button", { name: kind === "finished" ? "Tomorrow" : "Today" })).toHaveAttribute("aria-pressed", "true");
    if(kind === "finished") expect(within(schedule).getByText("Nothing scheduled for tomorrow.")).toBeInTheDocument();
  });

  it("crosses the local cutoff, preserves manual selection through refresh and resets at midnight", async () => {
    vi.setSystemTime(new Date(2026, 10, 9, 18, 59));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    renderToday();
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    const schedule = screen.getByRole("region", { name: "Schedule" });
    expect(within(schedule).getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
    await act(async () => { vi.setSystemTime(new Date(2026, 10, 9, 19)); window.dispatchEvent(new Event("focus")); });
    expect(within(schedule).getByRole("button", { name: "Tomorrow" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(schedule).getByRole("button", { name: "Today" }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    expect(within(schedule).getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(schedule).getByRole("button", { name: "Tomorrow" }));
    await act(async () => { vi.setSystemTime(new Date(2026, 10, 10, 0)); window.dispatchEvent(new Event("focus")); });
    expect(within(schedule).getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
  });

  it.each(["en", "zh-CN", "ja"] as const)("shows the email body while slow conversation detail is still pending (%s)", async locale => {
    let resolveDetail!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { resolveDetail = resolve; });
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/email/messages/mail-1") return pending;
      if (url === "/api/email/messages/mail-1?view=body") return Promise.resolve(response({ message: { bodyText: "Fast original body", hasBlockedRemoteImages: false, blockedRemoteImageCount: 0 } }));
      return Promise.resolve(successResponse(url));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday(managerValue(), locale);
    try {
      await userEvent.click(await screen.findByText(email.subject));
      const dialog = screen.getByRole("dialog", { name: email.subject });
      const sources = locale === "ja" ? "元のメール 1 件" : locale === "zh-CN" ? "1 封来源邮件" : "1 source email";
      await userEvent.click(within(dialog).getByText(sources));
      await userEvent.click(within(dialog.querySelector(".om-update-note-sources li")!).getByRole("button"));
      expect(await within(screen.getByRole("dialog")).findByText("Fast original body")).toBeInTheDocument();
      expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/email/messages/mail-1")).toHaveLength(1);
    } finally {
      await act(async () => resolveDetail(successResponse("/api/email/messages/mail-1")));
    }
    expect(await screen.findByText("Original email body")).toBeInTheDocument();
  });

  it.each(["done", "dismissed"] as const)("retains the original source for new grouped %s cards after a reload and queue change", async view => {
    const digest = "b".repeat(64);
    const key = "email:delivery:" + digest;
    const original = { ...email, deliveryKey: digest, accountId: "a", accountEmail: "a@example.com" };
    const copy = { ...original, id: "mail-copy", accountId: "b", accountEmail: "b@example.com" };
    let includeSource = true;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) return response({ messages: includeSource ? [original, copy] : [] });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    const mounted = renderToday();
    await userEvent.click(await screen.findByRole("button", { name: (view === "done" ? "Mark as done: " : "Dismiss: ") + email.subject }));
    const saved = JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!);
    expect(saved[view][key].emailId).toBe(email.id);
    mounted.unmount();
    includeSource = false;
    window.history.replaceState(null, "", "/today?view=" + view);
    renderToday();
    await userEvent.click(await screen.findByRole("button", { name: email.subject }));
    const dialog = await screen.findByRole("dialog", { name: "Email" });
    expect(await within(dialog).findByText("Original email body")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith("/api/email/messages/source?"))).toBe(false);
    expect(JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!)[view][key]).toBeTruthy();
  });

  it("recovers an older grouped reference outside the current queue, backfills its ID, and retries a missing source", async () => {
    const digest = "c".repeat(64);
    const key = "email:delivery:" + digest;
    window.history.replaceState(null, "", "/today?view=dismissed");
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: {}, cards: {}, dismissed: { [key]: { key, card: "mail", title: email.subject, dismissedAt: new Date().toISOString() } },
    }));
    let available = false;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages/source?")) {
        const params = new URL(url, "https://fixture.invalid").searchParams;
        expect(params.get("key")).toBe(digest);
        expect(params.get("subject")).toBe(email.subject);
        return available ? response({ messageId: email.id }) : response({ error: "Original email not found." }, 404);
      }
      if (url.startsWith("/api/email/messages?")) return response({ messages: [] });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday();
    await userEvent.click(await screen.findByRole("button", { name: email.subject }));
    expect(await screen.findByText(/Could not find the original email/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!).dismissed[key]).toBeTruthy();
    available = true;
    await waitFor(() => expect(screen.getByRole("button", { name: email.subject })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: email.subject }));
    const dialog = await screen.findByRole("dialog", { name: "Email" });
    expect(await within(dialog).findByText("Original email body")).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!).dismissed[key].emailId).toBe(email.id);
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: email.subject }));
    expect(await screen.findByRole("dialog", { name: "Email" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([input]) => String(input).startsWith("/api/email/messages/source?"))).toHaveLength(2);
  });

  it.each(["done", "dismissed"] as const)("opens the original email from an older saved %s card without restoring it", async view => {
    window.history.replaceState(null, "", `/today?view=${view}`);
    const key = `email:${email.id}`;
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: view === "done" ? { [key]: { key, card: "mail", title: email.subject, completedAt: new Date().toISOString() } } : {},
      dismissed: view === "dismissed" ? { [key]: { key, card: "mail", title: email.subject, dismissedAt: new Date().toISOString() } } : {},
      cards: {},
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    renderToday();
    const card = await screen.findByRole("button", { name: email.subject });
    card.focus();
    await userEvent.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Email" });
    expect(await within(dialog).findByText("Original email body")).toBeInTheDocument();
    const saved = JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!);
    expect(saved[view][key]).toBeTruthy();
    expect(window.location.search).toBe(`?view=${view}`);
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: email.subject })).toHaveFocus();
  });

  it.each(["done", "dismissed"] as const)("keeps %s mail hidden after fingerprint loss on reload and allows restoring it", async view => {
    let messages: InboxMessageListItem[] = [{ ...email, deliveryKey: "original-fingerprint", accountId: "a" }];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) return response({ messages });
      return successResponse(url);
    }));
    const mounted = renderToday();
    await userEvent.click(await screen.findByRole("button", { name: (view === "done" ? "Mark as done: " : "Dismiss: ") + email.subject }));
    mounted.unmount();
    messages = [{ ...email, deliveryKey: undefined, accountId: "a" }];
    clearClientResourceCacheForUser("user-1");
    const reloaded = renderToday();
    await screen.findByRole("button", { name: "Dismiss: Save follow-up task" });
    expect(within(screen.getByRole("region", { name: "From Mina" })).queryByText(email.subject)).not.toBeInTheDocument();
    reloaded.unmount();
    window.history.replaceState(null, "", "/today?view=" + view);
    renderToday();
    await userEvent.click(await screen.findByRole("button", { name: view === "done" ? "Reopen" : "Restore" }));
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!);
      expect(Object.keys(saved[view])).toEqual([]);
    });
  });
  it("counts identical cross-account deliveries once across Inbox pages and completes the whole Today group", async () => {
    const first = { ...email, accountId: "account-a", accountEmail: "a@example.com", deliveryKey: "shared", isUnread: true };
    const second = { ...first, id: "mail-copy", accountId: "account-b", accountEmail: "b@example.com", isUnread: false };
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) return response(url.includes("cursor=") ? { messages: [second] } : { messages: [first], nextCursor: "copy-page" });
      return successResponse(url);
    }));
    renderToday();
    expect(await screen.findByText("Received at 2 addresses")).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "From Mina" });
    expect(within(section).getAllByText(email.subject)).toHaveLength(1);
    expect(within(section).getByRole("tab", {name:/^Reply 1$/})).toBeInTheDocument();
    await userEvent.click(screen.getByText("Received at 2 addresses"));
    expect(screen.getByRole("button", { name: "a@example.com Unread" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "b@example.com Read" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mark as done: " + email.subject }));
    expect(within(section).queryByText(email.subject)).not.toBeInTheDocument();
    const state = JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!);
    expect(state.done["email:delivery:shared"]).toMatchObject({ title: email.subject });
    expect(first.isUnread).toBe(true);
    expect(second.isUnread).toBe(false);
  });

  it("keeps pinned FYI out of the action feed while its saved pin is retained", async () => {
    const deliveryCopies = [
      { id: "old-fyi", accountId: "a", accountEmail: "a@example.com", isUnread: true, workflowState: "fyi" as const },
      { id: "other-fyi", accountId: "b", accountEmail: "b@example.com", isUnread: true, workflowState: "fyi" as const },
    ];
    const message = { ...email, id: "old-fyi", accountId: "a", subject: "Pinned FYI", deliveryCopies, workflowState: "fyi" as const, receivedAt: "2020-01-01T00:00:00Z", triage: { ...email.triage, queue: "fyi" as const } };
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: {}, dismissed: {}, cards: {}, pinned: { "email:old-fyi": true }, mailPins: { "email:old-fyi": message },
    }));
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/email/messages/old-fyi") return response({ message: { ...message, deliveryCopies: [deliveryCopies[0], { ...deliveryCopies[1], isUnread: false }] } });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday();
    await screen.findByText(email.subject);
    expect(screen.queryByText("Pinned FYI")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /FYI/ })).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!).pinned["email:old-fyi"]).toBe(true);
  });

  it.each(["Bring back to Today", "Done", "Dismiss"])("reviews older To review mail in Today: %s without extra mail writes", async action => {
    window.history.replaceState(null, "", "/today?view=older");
    const old = { ...email, isUnread: true, subject: "Older action request", receivedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() };
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      if (String(input).endsWith("/open")) return response({ openedAt: new Date().toISOString() });
      if (String(input).startsWith("/api/email/messages?")) return response({ messages: [old, { ...old, id: "fyi", subject: "Old FYI", workflowState: "fyi" }, { ...old, id: "ancient", subject: "Elapsed window", receivedAt: new Date(Date.now() - 60 * 86_400_000).toISOString() }] });
      return successResponse(String(input));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday();
    expect(await screen.findByRole("heading", { name: "Review older items" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Older action request" })).toBeInTheDocument();
    expect(screen.queryByText("Old FYI")).not.toBeInTheDocument();
    expect(screen.queryByText("Elapsed window")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Today" })).toHaveAttribute("href", "/today");
    await userEvent.click(screen.getByRole("button", { name: "Older action request" }));
    expect(await screen.findByRole("dialog", { name: "Email" })).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog", { name: "Email" })).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/email/messages/mail-1/open", { method: "POST" }));
    const writesBeforeAction = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").length;
    await userEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Older action request" })).not.toBeInTheDocument());
    const state = JSON.parse(window.localStorage.getItem("albarque:today-state:v1:user-1")!);
    if (action === "Bring back to Today") expect(state.mailPins["email:mail-1"]).toMatchObject({ workflowState: "suggestions", isUnread: true });
    else expect(state[action === "Done" ? "done" : "dismissed"]["email:mail-1"]).toMatchObject({ emailId: "mail-1", title: "Older action request" });
    expect(old).toMatchObject({ workflowState: "suggestions", isUnread: true });
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET");
    if (action === "Bring back to Today") {
      expect(writes.map(([url]) => String(url))).toEqual(["/api/email/messages/mail-1/open"]);
      return;
    }
    // Done and Dismiss settle the request in Inbox too, so it stops counting under Needs action.
    await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET")).toHaveLength(writesBeforeAction + 1));
    const [url, init] = fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET").at(-1)!;
    expect(String(url)).toBe("/api/email/messages/bulk");
    expect(JSON.parse(String(init?.body))).toEqual({ action: "move_done", messageIds: ["mail-1"] });
  });

  it("moves completion to Done with undo and reopening, and restores dismissed rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    renderToday();
    const check = await screen.findByRole("button", { name: "Mark as done: Upload the revised draft." });
    await userEvent.click(check);
    expect(screen.queryByText("Upload the revised draft.")).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Do next" })).getByText("No work due now.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await userEvent.click(screen.getByRole("button", { name: "Mark as done: Upload the revised draft." }));
    await userEvent.click(screen.getByRole("link", { name: /^Done/ }));
    const completed = screen.getByRole("article");
    expect(within(completed).getByText("Upload the revised draft.")).toBeInTheDocument();
    expect(completed.querySelector("time")).toHaveAttribute("dateTime");
    await userEvent.click(within(completed).getByRole("button", { name: "Reopen" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Today" }));
    expect(screen.getByRole("button", { name: "Mark as done: Upload the revised draft." })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Dismiss: Upload the revised draft." }));
    vi.setSystemTime(Date.now() + 1000);
    await userEvent.click(screen.getByRole("button", { name: "Dismiss: Question about deadline" }));
    await userEvent.click(screen.getByRole("button", { name: "More Today actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /Dismissed/ }));
    const [latest, previous] = screen.getAllByRole("article");
    expect(within(latest).getByText("To review")).toBeInTheDocument();
    expect(within(previous).getByText("Do next")).toBeInTheDocument();
    await userEvent.click(within(latest).getByRole("button", { name: "Restore" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Today" }));
    expect(screen.getByText("Question about deadline")).toBeInTheDocument();
    expect(screen.queryByText("Upload the revised draft.")).not.toBeInTheDocument();
  });

  it("opens a current calendar gap with the configured manager chat and contextual actions", async () => {
    const event = { title: "Evening performance", startsAt: new Date(Date.now() + 86400000).toISOString(), timeZone: "Asia/Tokyo", location: "Concert hall" };
    const message = { id: "booking-update", role: "assistant", body: "Your Evening performance ticket was for 17:30. Shall I add it to your calendar?", createdAt: new Date().toISOString(),
      calendarGap: { sourceId: "booking-email", sourceVersion: "r1", event } };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/manager/updates/history")) return response({ messages: [message], conversationId: "updates-conversation", readAt: "1970-01-01", nextCursor: null });
      if (url === "/api/manager/updates/ticket-calendar?id=booking-email&kind=email") return response({ suggestion: event, revision: "r1" });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday(managerValue({ assistantName: "Alex" }));
    const updates = await screen.findByRole("region", { name: "From Alex" });
    await userEvent.click(await within(updates).findByRole("button", { name: /Your Evening performance/ }));
    const dialog = screen.getByRole("dialog", { name: "Evening performance" });
    expect(await within(dialog).findByRole("button", { name: "Add to calendar" })).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "Message Alex" })).toBeInTheDocument();
    expect(within(dialog).queryByText(/Paste an image/)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Adjust with/ })).not.toBeInTheDocument();
    expect(within(updates).getByRole("button", { name: "Show all activity" })).toBeInTheDocument();
    expect(within(updates).queryByRole("link", { name: "All updates" })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url, init]) => String(url) !== "/api/today/focus" && String(url) !== "/api/activity/today-visit" && !String(url).startsWith("/api/today/conversation?") && init?.method === "POST")).toBe(false);
    // Opening Today records one visit with whether mail rows showed; it is the only extra POST allowed above.
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/activity/today-visit").map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ mailRows: true }]));
  });

  it.each(["previous-day", "saved-unseen"])("omits schedule New indicators with %s state", async (stateKind) => {
    const now = new Date();
    const date = stateKind === "previous-day"
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1) : now;
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: {}, dismissed: {}, cards: { schedule: { day, ids: [], unseen: ["stale-event"] } },
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    renderToday();
    await screen.findByText("Mentor call");
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    const schedule = screen.getByRole("heading", { name: "Schedule" }).closest("section")!;
    expect(within(schedule).getByText("Research sync")).toBeInTheDocument();
    expect(within(schedule).getByText("Mentor call")).toBeInTheDocument();
    expect(within(schedule).getByText("2")).toBeInTheDocument();
    expect(schedule.querySelector(".om-today-unread, .om-today-new-count")).toBeNull();
    await userEvent.click(within(schedule).getByText("Mentor call"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("keeps refreshed calendar arrivals out of unread indicators and leaves earlier published updates in history", async () => {
    const current = new Date();
    const yesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1);
    let added = false;
    const events: number[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent<{ count: number }>).detail.count);
    window.addEventListener(todayUnreadEvent, listener);
    try {
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith("/api/manager/updates/history")) return response({ messages: [{
          id: "yesterday", role: "assistant", body: "", createdAt: yesterday.toISOString(),
          updateFinding: { id: "past", summary: "Yesterday's update", significance: "", nextStep: "", urgent: false, sources: [] },
        }] });
        if (added && url.startsWith("/api/calendar/google?")) return response({ connected: true, events: [{
          id: "new-appointment", title: "New appointment", startsAt: current.toISOString(), allDay: false,
        }] });
        return successResponse(url);
      }));
      renderToday();
      await screen.findByText("Mentor call");
      await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
      expect(screen.queryByText("Yesterday's update")).not.toBeInTheDocument();

      added = true;
      await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
      const appointment = await screen.findByText("New appointment");
      const schedule = screen.getByRole("heading", { name: "Schedule" }).closest("section")!;
      expect(schedule.querySelector(".om-today-unread, .om-today-new-count")).toBeNull();
      expect(events).not.toContain(1);
      await userEvent.click(appointment);
      expect(events.at(-1)).toBe(0);
    } finally {
      window.removeEventListener(todayUnreadEvent, listener);
    }
  });

  it("starts loading source mail while the project excerpt is open and reuses it on return", async () => {
    let resolveEmail!: (value: Response) => void;
    const pendingEmail = new Promise<Response>(resolve => { resolveEmail = resolve; });
    const fetchMock = vi.fn((input: string | URL | Request) => String(input) === "/api/email/messages/mail-1"
      ? pendingEmail : Promise.resolve(successResponse(String(input))));
    vi.stubGlobal("fetch", fetchMock);
    renderToday();
    await userEvent.click(await screen.findByText("Upload the revised draft."));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/email/messages/mail-1")).toHaveLength(1));
    expect(screen.getByRole("dialog", { name: "Project next step" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Read source email" }));
    expect(within(screen.getByRole("dialog")).getByRole("status")).toHaveTextContent("Loading email");
    await act(async () => resolveEmail(successResponse("/api/email/messages/mail-1")));
    expect(await screen.findByText("Original email body")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back to project" }));
    await userEvent.click(screen.getByRole("button", { name: "Read source email" }));
    expect(await screen.findByText("Original email body")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/email/messages/mail-1")).toHaveLength(1);
  });
  it("retries failed source preloads without leaving the email dialog", async () => {
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      if (String(input) === "/api/email/messages/mail-1") {
        reads += 1;
        return reads < 3 ? response({ error: "Unavailable" }, 503) : successResponse(String(input));
      }
      return successResponse(String(input));
    }));
    renderToday();
    await userEvent.click(await screen.findByText("Upload the revised draft."));
    await waitFor(() => expect(reads).toBe(1));
    await userEvent.click(screen.getByRole("button", { name: "Read source email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this email.");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Original email body")).toBeInTheDocument();
    expect(reads).toBe(3);
    expect(screen.getByRole("dialog", { name: "Email" })).toBeInTheDocument();
  });
  it("connects existing work, Calendar, Inbox, Proposals, and Updates without duplicate records or read mutations", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => successResponse(String(input)));
    vi.stubGlobal("fetch", fetchMock);

    renderToday();

    expect(await screen.findByText("Upload the revised draft.")).toBeInTheDocument();
    expect(screen.queryByText("Prepare outline")).not.toBeInTheDocument();
    expect(screen.getByText("Research sync")).toBeInTheDocument();
    expect(screen.getByText("Mentor call")).toBeInTheDocument();
    expect(screen.getByText("Question about deadline")).toBeInTheDocument();
    expect(screen.getByText("Save follow-up task")).toBeInTheDocument();
    expect(screen.getByText("Submit research proposal")).toBeInTheDocument();
    expect(await screen.findByText(/Your collaborator replied/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Source email" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("Upload the revised draft."));
    expect(screen.getByRole("dialog", { name: "Project next step" })).toBeInTheDocument();
    expect(within(screen.getByRole("dialog", { name: "Project next step" })).getByText("The proposal needs your revision.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Read source email" }));
    expect(await screen.findByText("Original email body")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reply" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Forward" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back to project" }));
    expect(within(screen.getByRole("dialog", { name: "Project next step" })).getByText("The proposal needs your revision.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByText("Research sync"));
    expect(screen.getByRole("link", { name: "Open in Calendar" })).toHaveAttribute("href", expect.stringContaining("itemId=calendar-1"));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByText("Question about deadline"));
    expect(await screen.findByRole("dialog", { name: email.subject })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/today");
    expect(fetchMock.mock.calls.filter(([url]) => String(url) !== "/api/today/focus" && String(url) !== "/api/activity/today-visit" && !String(url).startsWith("/api/today/conversation?")).every(([, init]) => !["PATCH", "POST", "PUT", "DELETE"].includes(String(init?.method ?? "GET")))).toBe(true);
  });

  it("opens source mail with return and submits typed and suggested actions through the same manager chat", async () => {
    const now = new Date().toISOString();
    const state = { conversationId: "updates-conversation", readAt: "1970-01-01T00:00:00Z", unread: 1, dismissedEventIds: [], available: true };
    const message = { id: "update-2", role: "assistant", body: "Security notice", createdAt: now,
      proactive: { eventId: "update-event", sourceMessageId: email.id, sender: email.sender, receivedAt: now,
        highlight: { replyAppropriate: true, summary: "Review the security notice", significance: "The sender requested a follow-up.", nextStep: "Add a follow-up.", evidence: [{messageId:email.id,quote:"The sender requested a follow-up."}] } } };
    let reply: object | undefined, run: object | undefined;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/manager/updates?")) return response(state);
      if (url === "/api/manager/updates" && init?.method === "PATCH") return response({ ...state, readAt: now, unread: 0 });
      if (url.startsWith("/api/manager/updates/action-state?")) return response({ actions: [
        { id: "manual-action", proposalId: proposal.id, kind: "project", state: "review", sourceIds: [email.id] },
      ], hiddenMessageIds: [] });
      if (url.startsWith("/api/manager/updates/history")) return response({ conversationId: state.conversationId, readAt: state.readAt, nextCursor: null, messages: [message, ...(reply ? [reply] : [])] });
      if (url === "/api/manager/updates/events/update-event/actions") return response({ status: "succeeded", actions: [{ id: "reply", kind: "reply", title: "Follow up", state: "review" }] });
      if (url === "/api/manager/chat-runs" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        run = { id: crypto.randomUUID(), conversationId: state.conversationId, clientTurnId: body.clientTurnId, status: "succeeded", updatedAt: now };
        reply = { id: "reply-1", role: "assistant", body: "I found the original notice.", replyTo: { messageId: message.id } };
        return response({ run });
      }
      if (url === "/api/manager/chat-runs") return response({ runs: run ? [run] : [] });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderToday(managerValue({ assistantName: "Alex" }));
    const update = await screen.findByRole("button", { name: /Review the security notice/ });
    expect(await within(update).findByLabelText("Unread")).toBeInTheDocument();
    await userEvent.click(update);
    const dialog = screen.getByRole("dialog", { name: email.subject });
    const input = within(dialog).getByRole("textbox", { name: "Message Alex" });
    await userEvent.type(input, "Use Friday at 16:00");
    await userEvent.click(within(dialog).getByText("1 source email"));
    await userEvent.click(within(dialog).getByRole("button", { name: /The sender requested a follow-up/ }));
    expect(await within(dialog).findByText("Original email body")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Back to Alex" }));
    expect(input).toHaveValue("Use Friday at 16:00");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Draft a reply" }));
    await within(dialog).findByText("I found the original notice.");
    const buttonRequest = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/manager/chat-runs" && init?.method === "POST");
    expect(JSON.parse(String(buttonRequest![1]!.body))).toMatchObject({ replyToMessageId: "update-2", userMessage: expect.stringContaining("Use Friday at 16:00") });
    await userEvent.type(input, "Research the notice");
    await userEvent.click(within(dialog).getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url, init]) => String(url) === "/api/manager/chat-runs" && init?.method === "POST")).toHaveLength(2));
    expect(fetchMock).toHaveBeenCalledWith("/api/manager/updates", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ action: "read", messageId: "update-2" }) }));
  });

  it("pins each Today list independently and restores the order on unpin", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    const mounted = renderToday();

    await screen.findByText("Upload the revised draft.");
    await screen.findByText("Save follow-up task");
    const work = screen.getByRole("region", { name: "Do next" });
    const mail = screen.getByRole("region", { name: "From Mina" });
    const pin = within(work).getByRole("button", { name: "Pin: Upload the revised draft." });
    await userEvent.click(pin);
    expect(pin).toHaveAttribute("aria-pressed", "true");
    expect(within(work).getAllByRole("button", { name: /^Pin: / })[0]).toBe(pin);

    await userEvent.click(within(mail).getByRole("button", { name: "Pin: Save follow-up task" }));
    expect(within(mail).getAllByRole("button", { name: /^Pin: / })[0]).toHaveAccessibleName("Pin: Save follow-up task");
    await userEvent.click(pin);
    expect(pin).toHaveAttribute("aria-pressed", "false");
    expect(within(work).getAllByRole("button", { name: /^Pin: / })[0]).toHaveAccessibleName("Pin: Upload the revised draft.");

    mounted.unmount();
    renderToday();
    const remounted = await screen.findByRole("button", { name: "Pin: Save follow-up task" });
    expect(remounted).toHaveAttribute("aria-pressed", "true");
  });

  it("creates a to-do with extra details through chat, retains failed instructions, and opens its saved notes", async () => {
    const task = { id: "todo-1", title: "Decide whether to attend", status: "open", sourceType: "update", sourceId: "update-1" };
    const notes = "If attending, check the shared ride.";
    let attempts = 0, run: object | undefined;
    const manager = managerValue();
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/manager/chat-runs" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({ replyToMessageId: "update-1", userMessage: expect.stringContaining(notes) });
        if (++attempts === 1) return response({ error: "Retry" }, 503);
        run = { id: "run-todo", conversationId: "updates-conversation", status: "succeeded", updatedAt: new Date().toISOString() };
        return response({ run });
      }
      if (url === "/api/manager/chat-runs") return response({ runs: run ? [run] : [] });
      if (url === "/api/workspace") return response({ workspace: { ...manager.workspace, tasks: [...manager.workspace.tasks, task] } });
      if (url === "/api/tasks/todo-1") return response({ taskNote: { bodyMd: notes } });
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    function WorkspaceHarness() {
      const [workspace, updateWorkspaceState] = useState(manager.workspace);
      return <ManagerWorkspaceContext.Provider value={{ ...manager, workspace, updateWorkspaceState }}><ToastProvider><Today /></ToastProvider></ManagerWorkspaceContext.Provider>;
    }
    renderWithIntl(<WorkspaceHarness />);
    await userEvent.click(await screen.findByText(/Your collaborator replied/));
    const dialog = screen.getByRole("dialog", { name: "Collaborator appointment" });
    const input = within(dialog).getByRole("textbox", { name: "Message Mina" });
    const instruction = "Add a to-do called " + task.title + ". Notes: " + notes;
    await userEvent.type(input, instruction);
    await userEvent.click(within(dialog).getByRole("button", { name: "Send message" }));
    expect(await within(dialog).findByText("Retry", { selector: '[role="alert"]' })).toBeInTheDocument();
    expect(input).toHaveValue(instruction);
    await userEvent.click(within(dialog).getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Do next" })).getByText(task.title)).toBeInTheDocument());
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await userEvent.click(within(screen.getByRole("region", { name: "Do next" })).getByText(task.title));
    const todo = screen.getByRole("dialog", { name: "To-do" });
    expect(await within(todo).findByText(notes)).toBeInTheDocument();
    expect(within(todo).getByRole("link", { name: "Open source update" })).toHaveAttribute("href", "/updates?message=update-1");
  });

  it("counts only Today shortlist rows even when Inbox has a larger total", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) return response({ messages: [email], counts: { ...emptyInboxCounts(), suggestions: 34 } });
      if (url === "/api/projects/attention") return response({ projects: [] });
      return successResponse(url);
    }));
    renderToday();

    expect(await screen.findByText("Question about deadline")).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "From Mina" });
    expect(within(section).getByRole("tab", {name:/^Reply 1$/})).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Show all activity" })).toBeInTheDocument();
  });

  it("names the account provider on a confirmation task and retains the deadline", async () => {
    const verification = {
      ...email, sender: '"Example Card" <info@card.example>', fromEmail: "info@card.example",
      recommendedAction: "create_work", triage: { ...email.triage, queue: "to_do", priority: "high",
        flags: ["security"], dueAt: new Date(Date.now() + 86400000).toISOString(),
        suggestedAction: "Review and confirm your information through the official app or website." },
    };
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) =>
      String(input).startsWith("/api/email/messages?") ? response({ messages: [verification] }) : successResponse(String(input))));
    renderToday();
    expect(await screen.findByRole("button", { name: /Confirm your account information with Example Card.*Due/i })).toBeInTheDocument();
  });

  it("loads past page one to find current urgent, pinned and overdue requests", async () => {
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const recent = Array.from({ length: 8 }, (_, index) => ({
      ...email, id: `recent-${index}`, subject: `Recent request ${index}`,
      receivedAt: new Date(Date.now() - index * 1000).toISOString(),
    }));
    const older = (id: string, triage: Partial<InboxMessageListItem["triage"]> = {}) => ({
      ...email, id, subject: id, receivedAt: old, triage: { ...email.triage, ...triage },
    });
    // Overdue work keeps its row for three days past the deadline.
    const overdue = older("Old overdue", { dueAt: new Date(Date.now() - 2 * 86_400_000).toISOString() });
    const urgent = older("Old urgent", { priority: "high" });
    const risk = older("Old account risk", { flags: ["risk"] });
    const future = older("Future deadline", { dueAt: new Date(Date.now() + 7 * 86400000).toISOString(), flags: ["deadline"], priority: "low" });
    // An unresolved reply request stays visible through its quiet-age window, so a routine one must be low priority to drop out.
    const stale = older("Old routine", { priority: "low" });
    const pinned = { ...older("Old pinned"), isPinned: true };
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: {}, dismissed: {}, cards: {}, pinned: { "email:Old local pin": true },
    }));
    const localPin = older("Old local pin");
    const requested: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) {
        requested.push(url);
        const cursor = new URL(url, "http://localhost").searchParams.get("cursor");
        return response(cursor ? { messages: [overdue, urgent, risk, future, stale, pinned, localPin] }
          : { messages: recent, nextCursor: "older-page" });
      }
      return successResponse(url);
    }));
    renderToday();
    expect(await screen.findByText("Old overdue")).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "From Mina" });
    for (const title of ["Old urgent", "Old account risk", "Old pinned", "Old local pin", "Recent request 4"]) {
      expect(within(section).getByText(title)).toBeInTheDocument();
    }
    expect(within(section).queryByText("Old routine")).not.toBeInTheDocument();
    expect(within(section).queryByText("Future deadline")).not.toBeInTheDocument();
    expect(within(section).getByText("Recent request 5")).toBeInTheDocument();
    expect(within(section).getByRole("tab",{name:"Reply 13"})).toBeInTheDocument();
    expect(requested).toHaveLength(2);
    expect(requested[1]).toContain("cursor=older-page");
    expect(requested.every(url => url.includes("includeCounts=false"))).toBe(true);
    await userEvent.click(within(section).getByRole("button", { name: "Mark as done: Recent request 0" }));
    expect(within(section).queryByText("Recent request 0")).not.toBeInTheDocument();
    expect(within(section).getByText("Recent request 5")).toBeInTheDocument();
  });

  it("reports a later-page failure and retries the complete shortlist", async () => {
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) {
        if (!url.includes("cursor=")) return response({ messages: [email], nextCursor: "older" });
        return fail ? response({ error: "Mailbox unavailable" }, 500) : response({ messages: [] });
      }
      return successResponse(url);
    }));
    renderToday();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load Inbox.");
    expect(screen.getByText(email.subject)).toBeVisible();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(email.subject)).toBeInTheDocument();
  });

  it.each([
    ["en", "Done", "Reopen"],
    ["zh-CN", "已完成", "重新打开"],
    ["ja", "完了", "未完了に戻す"],
  ] as const)("renders the Done archive and reopening in %s", async (locale, doneLabel, reopenLabel) => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    window.history.replaceState(null, "", "/today?view=done");
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: { "email:saved": { key: "email:saved", title: "Handled mail", card: "mail", completedAt: new Date().toISOString() } },
      dismissed: {}, cards: {},
    }));
    renderToday(managerValue(), locale);
    expect(screen.getByText(doneLabel)).toBeInTheDocument();
    expect(screen.getByText("Handled mail")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: reopenLabel }));
    expect(screen.queryByText("Handled mail")).not.toBeInTheDocument();
  });

  it("keeps the Dismissed archive in the compact header menu", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    renderToday();
    await userEvent.click(screen.getByRole("button", { name: "More Today actions" }));
    expect(await screen.findByRole("menuitem", { name: "Dismissed" })).toBeInTheDocument();
  });

  it("restores older dismissed completions as active items", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    window.history.replaceState(null, "", "/today?view=dismissed");
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: { "email:mail-1": true }, cards: {},
      dismissed: { "email:mail-1": { key: "email:mail-1", title: email.subject, card: "mail", dismissedAt: new Date().toISOString() } },
    }));
    renderToday();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Today" }));
    expect(await screen.findByRole("button", { name: "Mark as done: " + email.subject })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Done" })).toBeInTheDocument();
  });

  it("persists Done email and Proposal snapshots across reload and supports legacy completion flags", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    window.localStorage.setItem("albarque:today-state:v1:user-1", JSON.stringify({
      done: { "email:legacy-missing": true }, dismissed: {}, cards: {},
    }));
    const mounted = renderToday();
    await userEvent.click(await screen.findByRole("button", { name: "Mark as done: Question about deadline" }));
    expect(screen.queryByRole("button",{name:"Mark as done: Save follow-up task"})).not.toBeInTheDocument();
    act(()=>window.dispatchEvent(new CustomEvent("albarque:proposal-resolved",{detail:{ownerId:"user-1",id:proposal.id,title:proposal.title,status:"approved",updatedAt:new Date().toISOString()}})));
    expect(within(screen.getByRole("region", { name: "From Mina" })).getByRole("tab",{name:"Reply 0"})).toBeInTheDocument();
    mounted.unmount();
    window.history.replaceState(null, "", "/today?view=done");
    renderToday();
    expect(screen.getByText("Question about deadline")).toBeInTheDocument();
    expect(screen.getByText("Save follow-up task")).toBeInTheDocument();
    const legacy = screen.getByText("Previously completed item").closest("article")!;
    expect(legacy.querySelector("time")).toBeNull();
    await userEvent.click(within(legacy).getByRole("button", { name: "Reopen" }));
    expect(screen.queryByText("Previously completed item")).not.toBeInTheDocument();
    const mail = screen.getByText("Question about deadline").closest("article")!;
    await userEvent.click(within(mail).getByRole("button", { name: "Reopen" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Today" }));
    expect(await screen.findByText("Question about deadline")).toBeInTheDocument();
    expect(screen.queryByText("Save follow-up task")).not.toBeInTheDocument();
  });

  it("moves an email request into Do next and reopens the exact original note", async () => {
    const action = "Upload the revised figures";
    const summary = "The collaborator needs the final figures for review.";
    const original = "Could you upload the revised figures? The spreadsheet has had enough adventures for one week.";
    const source = {
      ...email,
      triage: { ...email.triage, queue: "to_do", suggestedAction: action, summary, dueAt: "2026-11-20" },
      recommendedAction: "create_work",
      workQueueStatus: "active",
    };
    const message = { id: "manager-original", role: "assistant", body: original };
    const task = {
      id: "saved-request", title: action, status: "open", sourceType: "update", sourceId: message.id,
      sourceEmailMessageId: email.id, deadlineDate: source.triage.dueAt, updatedAt: new Date().toISOString(),
    };
    const save = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) return response({ messages: [source], counts: emptyInboxCounts() });
      if (url === "/api/email/messages/mail-1") return response({ message: { ...source, bodyText: "Original email", thread: [] } });
      if (url.startsWith("/api/today/conversation?")) return response({ conversationId: "review-mail-1", standalone: true, message });
      if (url === "/api/manager/updates/todos") {
        save(JSON.parse(String(init?.body)));
        return response({ task });
      }
      if (url === "/api/tasks/saved-request") return response({ taskNote: { bodyMd: summary } });
      return successResponse(url);
    }));
    function Host() {
      const [workspace, updateWorkspaceState] = useState(managerValue().workspace);
      return <ManagerWorkspaceContext.Provider value={managerValue({ assistantName: "Sora", workspace, updateWorkspaceState })}>
        <ToastProvider><Today /></ToastProvider>
      </ManagerWorkspaceContext.Provider>;
    }
    renderWithIntl(<Host />);
    const from = within(screen.getByRole("region", { name: "From Sora" }));
    await userEvent.click(await from.findByText(action, { selector: ".om-today-activity-sentence" }));
    await screen.findByRole("button", { name: "Save to Do next" });
    await waitFor(() => expect(screen.getByText(original)).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Save to Do next" }));
    expect(save).toHaveBeenCalledExactlyOnceWith({ messageId: message.id, emailId: email.id, title: action, notes: summary, deadline: source.triage.dueAt });
    await waitFor(() => expect(from.getByRole("tab", { name: "Tasks 0" })).toBeInTheDocument());
    const next = within(screen.getByRole("region", { name: "Do next" }));
    expect(next.getByText(action)).toBeInTheDocument();
    const dialog = within(screen.getByRole("dialog", { name: "To-do" }));
    expect(await dialog.findByText(summary, { selector: "li" })).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Read Sora’s original message" }));
    expect(await dialog.findByText(original, { selector: "blockquote" })).toBeInTheDocument();
  });

  it("completes canonical to-dos and reopens them from Done, retaining failed changes for retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    const task = { id: "today-todo", title: "Canonical to-do", status: "open" as const, sourceType: "update" as const, updatedAt: new Date().toISOString() };
    const persist = vi.fn();
    let fail = true;
    function Host() {
      const [workspace, setWorkspace] = useState<ManagerWorkspaceValue["workspace"]>({ ...managerValue().workspace, tasks: [task] });
      const manager = managerValue({ workspace });
      manager.persistWorkspaceMutation = async command => {
        persist(command);
        if (fail) throw new Error("Save failed");
        setWorkspace(previous => applyWorkspaceMutationResult(previous, command, { appliedRefs: [] }));
        return { appliedRefs: [] };
      };
      return <ManagerWorkspaceContext.Provider value={manager}>
        <ToastProvider><Today /></ToastProvider>
      </ManagerWorkspaceContext.Provider>;
    }
    renderWithIntl(<Host />);
    await userEvent.click(await within(screen.getByRole("region",{name:"Do next"})).findByRole("button", { name: "Mark as done: Canonical to-do" }));
    expect(await screen.findByText("Could not update the to-do. Try again.")).toBeInTheDocument();
    expect(within(screen.getByRole("region",{name:"Do next"})).getByText(task.title)).toBeInTheDocument();
    fail = false;
    await userEvent.click(within(screen.getByRole("region",{name:"Do next"})).getByRole("button", { name: "Mark as done: Canonical to-do" }));
    expect(screen.queryByText(task.title)).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Undo" }).at(-1)!);
    expect(await within(screen.getByRole("region",{name:"Do next"})).findByText(task.title)).toBeInTheDocument();
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ mutation: expect.objectContaining({ patch: { status: "open", completedAt: null } }) }));
    await userEvent.click(within(screen.getByRole("region",{name:"Do next"})).getByRole("button", { name: "Mark as done: Canonical to-do" }));
    await userEvent.click(screen.getByRole("link", { name: /^Done/ }));
    fail = true;
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(screen.getByText(task.title)).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(screen.queryByText(task.title)).not.toBeInTheDocument();
  });

  it("remounts user-scoped state synchronously when the account changes", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    const first = managerValue();
    const result = renderToday(first);
    expect(await screen.findByText("Research sync")).toBeInTheDocument();

    const workspace = {
      ...initialWorkspace,
      tasks: [],
      calendarItems: [],
    };
    const second = managerValue({ userId: "user-2", workspace, loadedWorkspace: workspace } as Partial<ManagerWorkspaceValue>);
    await act(async () => {
      result.rerender(
        <ManagerWorkspaceContext.Provider value={second}>
          <Today />
        </ManagerWorkspaceContext.Provider>,
      );
      await Promise.resolve();
    });

    expect(screen.queryByText("Research sync")).not.toBeInTheDocument();
    expect(await screen.findByText("Upload the revised draft.")).toBeInTheDocument();
  });

  it("uses localized copy when the Project endpoint returns an English error", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/projects/attention") return response({ error: "Project attention is unavailable. Try again." }, 500);
      return successResponse(url);
    }));
    renderToday(managerValue(), "ja");

    expect((await screen.findAllByText("プロジェクトを読み込めませんでした。")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Project attention is unavailable. Try again.")).not.toBeInTheDocument();
  });

  it("keeps local work and Calendar usable when every remote section fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ error: "Unavailable" }, 500)));

    renderToday();

    expect(screen.getByText("Research sync")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThanOrEqual(4));
    expect(screen.queryByText("Nothing needs immediate attention.")).not.toBeInTheDocument();
  });

  it("opens a Proposal window without navigating or loading the retired queue", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => successResponse(String(input))));
    renderToday();

    await userEvent.click(await screen.findByText("Save follow-up task"));

    expect(window.location.pathname).toBe("/today");
    const dialog = await screen.findByRole("dialog", { name: "Proposal" });
    expect(await within(dialog).findByRole("button", { name: "Approve selected" })).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: proposal.title })).toBeInTheDocument();
    expect(within(dialog).getByText("Reason")).toBeInTheDocument();
    expect(screen.queryByText(/Suggested ·/)).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the shared Today chat without sending a model request or navigating", async () => {
    const manager = managerValue();
    const fetcher = vi.fn(async (input: string | URL | Request, _options?: RequestInit) => successResponse(String(input)));
    vi.stubGlobal("fetch", fetcher);
    renderToday(manager);
    await userEvent.click(await screen.findByRole("button", { name: "Chat with Mina" }));
    expect(screen.getByRole("dialog", { name: "Mina" })).toHaveAttribute("aria-modal", "false");
    expect(screen.getByRole("textbox", { name: "Message Mina" })).toHaveValue("");
    expect(manager.setWorkHelpRequest).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.filter(([url]) => String(url) !== "/api/today/focus" && String(url) !== "/api/activity/today-visit").every(([, options]) => !(options as RequestInit | undefined)?.method || (options as RequestInit).method !== "POST")).toBe(true);
    expect(window.location.pathname).not.toBe("/manager");
    expect(screen.queryByRole("button", { name: "Help me prioritize" })).not.toBeInTheDocument();
  });
  it("leads To review with the saved next step and keeps source context in the detail", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      if (String(input).startsWith("/api/email/messages?")) return response({ messages: [{ ...email, triage: { ...email.triage, suggestedAction: "Send the revised draft" } }], counts: emptyInboxCounts(), total: 1 });
      return successResponse(String(input));
    }));
    renderToday();
    const section = screen.getByRole("region", { name: "From Mina" });
    const card = await within(section).findByRole("button", { name: "Send the revised draft" });
    expect(within(section).queryByText("Question about deadline · Professor Chen")).not.toBeInTheDocument();
    await userEvent.click(card);
    expect(await screen.findByRole("dialog", { name: "Question about deadline" })).toBeVisible();
  });

  it("uses semantic selection inside Do next and leaves an expired source in the wider records", async () => {
    const currentId = "10000000-0000-4000-8000-000000000001";
    const staleId = "10000000-0000-4000-8000-000000000002";
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/projects/attention") return response({ projects: [
        { id: staleId, title: "Expired June request", kind: "other", status: "active", targetAt: "2026-06-20", goalIds: [], summary: "", updatedAt: "2026-06-20T00:00:00Z", handoff: null, milestones: [] },
        { id: currentId, title: "Current paper", kind: "other", status: "active", goalIds: [], summary: "", updatedAt: "2026-11-07T00:00:00Z", handoff: { state: "your_turn", status: "Revised table received", nextStep: "Review the revised table", sourceIds: [] }, milestones: [] },
      ] });
      if (url === "/api/today/focus") {
        const scope = JSON.parse(String(init?.body));
        return response({ work: [{ key: scope.sources.find((s: { id: string }) => s.id === currentId).key, reason: "The collaborator is waiting for today's revised results." }], mail: [], assessedAt: new Date().toISOString(), incomplete: false });
      }
      return successResponse(url);
    });
    vi.stubGlobal("fetch", fetcher);
    renderToday(managerValue({ userId: "semantic-owner" }));
    await screen.findByText("The collaborator is waiting for today's revised results.");
    const work = screen.getByRole("region", { name: "Do next" });
    expect(within(work).getByText("Review the revised table")).toBeInTheDocument();
    expect(within(work).queryByText("Expired June request")).not.toBeInTheDocument();
    expect(fetcher.mock.calls.filter(([url, init]) => String(url) !== "/api/today/focus" && String(url) !== "/api/activity/today-visit" && !String(url).startsWith("/api/today/conversation?") && init?.method === "POST")).toHaveLength(0);
    await userEvent.click(within(work).getByRole("button", { name: "Ask Mina about Review the revised table" }));
    expect(screen.getByRole("dialog", { name: "Mina" })).toHaveTextContent("Selected source: Review the revised table");
  });

  it("renders localized empty guidance when nothing needs attention", async () => {
    const manager = managerValue({
      workspace: { ...initialWorkspace, tasks: [], calendarItems: [] },
      loadedWorkspace: { ...initialWorkspace, tasks: [], calendarItems: [] },
    } as Partial<ManagerWorkspaceValue>);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/email/messages/mail-1") return response({ message: { ...email, bodyText: "Original email body", attachments: [], recipients: [], thread: [] } });
      if (url.startsWith("/api/email/messages?")) return response({ messages: [], counts: emptyInboxCounts() });
      if (url === "/api/review") return response({ packets: [] });
      if (url === "/api/projects/attention") return response({ projects: [] });
      if (url === "/api/manager/updates/calendar-gaps?urgent=true") return response({ gaps: [] });
      if (url.startsWith("/api/manager/updates?")) return response({ conversationId: "updates-conversation", paused: false, readAt: new Date().toISOString(), unread: 0, dismissedEventIds: [], available: true });
      if (url.startsWith("/api/manager/updates/history")) return response({ messages: [] });
      if (url.startsWith("/api/calendar/google?")) return response({ connected: false, events: [] });
      return response({}, 404);
    }));

    renderToday(manager);

    const activity = screen.getByRole("region", { name: "From Mina" });
    expect(await within(activity).findByText("Nothing needs immediate attention.")).toBeInTheDocument();
  });
});

it("shows current calendar actions newest-first and leaves informational, expired and dismissed updates in history",async()=>{
 const saved=Array.from({length:25},(_,index)=>({id:"history-"+index,role:"assistant",body:"",createdAt:new Date(Date.now()-(index===24 ? 86400000 : index*60000)).toISOString(),
 ...(index===22?{}:{calendarGap:index===24?{...futureGap("gap-"+index,"Event "+index),event:{...futureGap("gap-"+index,"Event "+index).event,startsAt:"2020-01-01T00:00:00Z"}}:futureGap("gap-"+index,"Event "+index)}),
 updateFinding:{id:"f-"+index,summary:"Historical message "+index,significance:"",nextStep:"",urgent:false,dismissed:index===1,sources:[]}}));
 vi.stubGlobal("fetch",vi.fn(async(input:string|URL|Request)=>String(input).startsWith("/api/manager/updates/history")?response({conversationId:"updates-conversation",messages:saved,nextCursor:null,readAt:"1970-01-01"}):successResponse(String(input))));
 renderToday();
 await screen.findByText("Historical message 3");
 expect(screen.queryByText("Historical message 1")).toBeNull();
 expect(screen.getByText("Historical message 20")).toBeInTheDocument();
 expect(screen.queryByText("Historical message 22")).toBeNull();
 expect(screen.queryByText("Historical message 24")).toBeNull();
 const card=screen.getByRole("region",{name:"From Mina"});
 expect(card.querySelectorAll(".om-today-activity-open")).toHaveLength(24);
 expect([...card.querySelectorAll(".om-today-activity-open")].find(button=>button.textContent?.includes("Historical message"))).toHaveTextContent("Historical message 0");
 expect(within(card).getByRole("tabpanel")).toHaveAttribute("tabindex", "0");
 expect(within(card).getByRole("button",{name:"Show all activity"})).toBeInTheDocument();
});

it("keeps actionable mail and a proposal in distinct tabs, suppressing the mail copy of the proposed task", async () => {
  const linked = { ...email, id: "linked-action", subject: "Linked action",
    recommendedAction: "create_work", workPacketId: "task-proposal",
    triage: { ...email.triage, queue: "to_do", suggestedAction: "Submit the revised form" } };
  const independent = { ...linked, id: "independent-action", subject: "Independent action", workPacketId: undefined,
    triage: { ...linked.triage, suggestedAction: "Resubmit the rejected application" } };
  const packet = { ...proposal, id: "task-proposal", title: "Submit the revised form",
    source: { type: "manual", messageId: linked.id },
    mutations: [{ id: "requested-task", kind: "create_task", task: { title: "Submit the revised form" } }] };
  const noise = { ...packet, id: "optional-proposal", title: "Consider a newsletter invitation",
    source: { type: "email" } };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("/api/email/messages?")) return response({ messages: [linked, independent, email] });
    if (url === "/api/review") return response({ packets: [packet, noise] });
    if (url.startsWith("/api/manager/updates/history")) return response({ messages: [], nextCursor: null });
    return successResponse(url);
  }));
  renderToday();
  const feed = within(screen.getByRole("region", { name: "From Mina" }));
  await feed.findByRole("tab", { name: "All 3" });
  expect(feed.queryByText("Linked action", { exact: false })).not.toBeInTheDocument();
  expect(feed.queryByText(noise.title)).not.toBeInTheDocument();
  await userEvent.click(feed.getByRole("tab", { name: "Tasks 1" }));
  expect(feed.getByText("Resubmit the rejected application")).toBeInTheDocument();
  expect(feed.queryByText(packet.title)).not.toBeInTheDocument();
  await userEvent.click(feed.getByRole("tab", { name: "Proposals 1" }));
  expect(feed.getByText(packet.title)).toBeInTheDocument();
  expect(feed.queryByText("Resubmit the rejected application")).not.toBeInTheDocument();
  await userEvent.click(feed.getByRole("tab", { name: "Reply 1" }));
  expect(feed.getByText(email.subject)).toBeInTheDocument();
  expect(feed.queryByText(packet.title)).not.toBeInTheDocument();
});

it("reviews a bounded subset above sixty sources without hiding unreviewed items or claiming an outage",async()=>{
 const tasks=Array.from({length:65},(_,i)=>({id:"10000000-0000-4000-8000-"+String(i).padStart(12,"0"),title:"Unreviewed task "+i,status:"open",sourceType:"update",priority:"normal",updatedAt:"2026-11-08T00:00:00Z"}));
 const base=managerValue();
 const manager=managerValue({userId:"large-today-owner",workspace:{...base.workspace,tasks},loadedWorkspace:{...base.workspace,tasks}} as Partial<ManagerWorkspaceValue>);
 const fetcher=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
  if(String(input)==="/api/today/focus")return response({work:[],mail:[],assessedAt:new Date().toISOString(),incomplete:false});
  return successResponse(String(input));
 });
 vi.stubGlobal("fetch",fetcher);renderToday(manager);
 await waitFor(()=>expect(fetcher.mock.calls.some(([input])=>String(input)==="/api/today/focus")).toBe(true));
 const request=fetcher.mock.calls.find(([input])=>String(input)==="/api/today/focus");
 expect(JSON.parse(String(request?.[1]?.body)).sources).toHaveLength(60);
 await waitFor(()=>expect(within(screen.getByRole("region",{name:"Do next"})).queryByText("Unreviewed task 0")).not.toBeInTheDocument());
 expect(within(screen.getByRole("region",{name:"From Mina"})).queryByText("Unreviewed task 64")).not.toBeInTheDocument();
 expect(within(screen.getByRole("region",{name:"Do next"})).getByText("Unreviewed task 64")).toBeInTheDocument();
 expect(screen.queryByText(/assessment is incomplete or unavailable/)).not.toBeInTheDocument();
});

it("keeps the reviewed Do next list while a background source refresh is pending", async () => {
  const currentId = "10000000-0000-4000-8000-000000000011";
  const excludedId = "10000000-0000-4000-8000-000000000012";
  const projects = [currentId, excludedId].map((id, index) => ({ id, title: `Refresh paper ${index}`, kind: "other", status: "active", goalIds: [], summary: "", updatedAt: "2026-11-08T00:00:00Z", handoff: { state: "your_turn", status: "Ready", nextStep: index ? "Excluded work" : "Keep this handoff", sourceIds: [] }, milestones: [] }));
  let loads = 0;
  let resolveProjects!: (value: Response) => void;
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === "/api/projects/attention") {
      if (++loads === 1) return response({ projects });
      return new Promise<Response>(resolve => { resolveProjects = resolve; });
    }
    if (String(input) === "/api/today/focus") {
      const scope = JSON.parse(String(init?.body));
      return response({ work: [{ key: scope.sources.find((source: { id: string }) => source.id === currentId).key, reason: "Selected handoff" }], mail: [], incomplete: false, assessedAt: "first" });
    }
    return successResponse(String(input));
  });
  vi.stubGlobal("fetch", fetcher);
  renderToday(managerValue({ userId: "stable-component-owner" }));
  await screen.findByText("Selected handoff");
  expect(screen.queryByText("Excluded work")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(loads).toBe(2));
  expect(screen.getByText("Selected handoff")).toBeInTheDocument();
  expect(screen.queryByText("Excluded work")).not.toBeInTheDocument();
  await act(async () => resolveProjects(response({ projects })));
  expect(screen.getByText("Selected handoff")).toBeInTheDocument();
  expect(screen.queryByText("Excluded work")).not.toBeInTheDocument();
  expect(fetcher.mock.calls.filter(([url]) => String(url) === "/api/today/focus")).toHaveLength(1);
});

it("keeps priority-review failures silent without a status row above the cards", async () => {
 const fetcher = vi.fn(async (input: string | URL | Request) => String(input) === "/api/today/focus"
   ? response({ code: "capacity_wait" }, 503) : successResponse(String(input)));
 vi.stubGlobal("fetch", fetcher);
 const { container } = renderToday(managerValue({ userId: "silent-recovery" }));
 await waitFor(() => expect(fetcher.mock.calls.some(([input]) => String(input) === "/api/today/focus")).toBe(true));
 await act(async () => {});
 expect(container.querySelector(".om-today-assessment-status")).toBeNull();
 expect(screen.queryByRole("button", { name: "Retry review" })).not.toBeInTheDocument();
 expect(screen.getByText("Upload the revised draft.")).toBeInTheDocument();
});

it.each(["approve","dismiss","hide"])("shares canonical action state while separating news dismissal: %s",async choice=>{
 let approved=false,hidden=false;
 const event={title:"ICC Chat Club",startsAt:"2026-11-10T06:15:00Z",timeZone:"Asia/Tokyo",location:"ICC Lounge"};
 const calendarProposal={...proposal,id:"club-proposal",title:event.title,mutations:[{id:"club-event",kind:"create_calendar_item",calendarItem:event}],selectedMutationIds:["club-event"],source:{type:"email",messageId:"club-email"}} as ReviewPacketSummary;
 const update={id:"club-news",role:"assistant",body:"Reminder for tomorrow's Japanese Chat Club.",createdAt:new Date().toISOString(),calendarGap:{sourceId:"club-email",sourceVersion:"v1",event},
   ...(choice==="dismiss"?{updateFinding:{id:"club-review",summary:"Reminder for tomorrow's Japanese Chat Club.",significance:"",nextStep:"",sources:[],calendarReview:{key:"club"}}}:{})};
 const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=String(input);
  if(url.startsWith("/api/manager/updates/action-state?"))return response({actions:[{id:"club-action",proposalId:calendarProposal.id,mutationId:"club-event",title:event.title,kind:"calendar",state:approved?(choice==="dismiss"?"dismissed":"saved"):"review",sourceIds:["club-email"]}],hiddenMessageIds:hidden?["club-news"]:[]});
  if(url.startsWith("/api/manager/updates/history"))return response({messages:[update],conversationId:"updates-conversation",readAt:"1970-01-01",nextCursor:null});
  if(url==="/api/review")return response({packets:approved?[]:[calendarProposal]});
  if(choice==="approve" && url.startsWith("/api/today/conversation?"))return response({conversationId:"updates-conversation",message:update,standalone:false,proposalId:calendarProposal.id});
  if(url==="/api/approvals/proposal/club-proposal")return response({item:{id:calendarProposal.id,kind:"proposal",title:event.title,status:"pending",view:"suggested",updated_at:calendarProposal.updatedAt},proposal:calendarProposal});
  if(url==="/api/proposals/club-proposal"&&init?.method==="PATCH"){approved=true;return response({proposal:{...calendarProposal,status:choice==="dismiss"?"rejected":"approved"}});}
  if(url==="/api/manager/updates/hide-news"){hidden=true;return response({hidden:true});}
  if(url==="/api/workspace")return response({workspace:initialWorkspace});
  return successResponse(url);
 });
 vi.stubGlobal("fetch",fetcher);const page=renderToday();
 const needs=await screen.findByRole("region",{name:"From Mina"});
 await waitFor(()=>expect(within(needs).getByText(event.title)).toBeInTheDocument());
 const updates=screen.getByRole("region",{name:"From Mina"});
 if(choice==="dismiss")await userEvent.click(within(needs).getByRole("button",{name:"Dismiss: "+event.title}));
 else{
  const linkedCard = await within(updates).findByRole("button", { name: /ICC Chat Club.*Awaiting review/ });
  expect(linkedCard).toHaveTextContent("Nov 10 · Review calendar entry");
  expect(within(updates).getAllByText(event.title)).toHaveLength(1);
  await userEvent.click(linkedCard);
  if(choice==="hide"){
   await userEvent.click(await screen.findByRole("button",{name:"Hide update from Today"}));
   await waitFor(()=>expect(within(updates).queryByRole("button",{name:/ICC Chat Club.*Awaiting review/})).not.toBeInTheDocument());
   expect(within(needs).getByText(event.title)).toBeInTheDocument();
   expect(fetcher.mock.calls.some(([url,init])=>String(url).includes("/api/proposals/")&&init?.method==="PATCH")).toBe(false);
   return;
  }
  const approve = await screen.findByRole("button",{name:"Approve selected"});
  expect(screen.queryByRole("button",{name:"Review calendar proposal"})).not.toBeInTheDocument();
  await userEvent.click(approve);
 }
 await waitFor(()=>expect(within(needs).queryByText(event.title)).not.toBeInTheDocument());
 await waitFor(()=>expect(within(updates).queryByRole("button",{name:/ICC Chat Club.*Awaiting review/})).not.toBeInTheDocument());
 const archived=JSON.parse(localStorage.getItem("albarque:today-state:v1:user-1")!);
 expect(archived[choice==="dismiss"?"dismissed":"done"]["proposal:club-proposal"].title).toBe(event.title);
 if(choice==="dismiss"){
   page.unmount();
   const refreshed=renderToday();
   expect(await screen.findByRole("tab",{name:"Conflicts 0"})).toBeVisible();
   await waitFor(()=>expect(screen.getByRole("button",{name:"Refresh"})).toBeEnabled());
   expect(screen.getByRole("tab",{name:"Conflicts 0"})).toBeVisible();
   expect(screen.queryByRole("button",{name:/Reminder for tomorrow/})).not.toBeInTheDocument();
   refreshed.unmount();
   window.history.replaceState(null,"","/today?view=dismissed");
   renderToday();
   expect(await screen.findByText(event.title)).toBeVisible();
 }
 expect(fetcher.mock.calls.some(([url,init])=>String(url).includes("ticket-calendar")&&init?.method==="POST")).toBe(false);
});

it("does not flash an excluded handoff or its new badge when unrelated sources change", async () => {
  const id = "10000000-0000-4000-8000-000000000091";
  const project = { id, title: "Stable paper", kind: "other", status: "active", goalIds: [], summary: "", updatedAt: "2026-11-08T00:00:00Z", handoff: { state: "your_turn", status: "Ready", nextStep: "Excluded handoff", sourceIds: [] }, milestones: [] };
  let loads = 0;
  let reviews = 0;
  let finishReview!: (value: Response) => void;
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "/api/projects/attention") return response({ projects: [project] });
    if (url === "/api/email/messages?" || url.startsWith("/api/email/messages?")) {
      const base = successResponse(url);
      if (++loads > 1) return response({ messages: [{ ...email, id: "mail-refreshed", subject: "Refreshed mail" }], counts: { ...emptyInboxCounts(), suggestions: 1 } });
      return base;
    }
    if (url === "/api/today/focus") {
      if (++reviews === 1) return response({ work: [], mail: [], incomplete: false, assessedAt: "first" });
      return new Promise<Response>(resolve => { finishReview = resolve; });
    }
    return successResponse(url);
  });
  vi.stubGlobal("fetch", fetcher);
  renderToday(managerValue({ userId: "unrelated-source-refresh" }));
  const work = screen.getByRole("region", { name: "Do next" });
  await waitFor(() => expect(reviews).toBe(1));
  await waitFor(() => expect(within(work).queryByText("Excluded handoff")).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(reviews).toBe(2));
  expect(within(work).queryByText("Excluded handoff")).not.toBeInTheDocument();
  expect(within(work).queryByText("2 new")).not.toBeInTheDocument();
  expect(within(work).getByText("No work due now.")).toBeInTheDocument();
  await act(async () => finishReview(response({ work: [], mail: [], incomplete: false, assessedAt: "second" })));
  expect(within(work).queryByText("Excluded handoff")).not.toBeInTheDocument();
});
it("keeps automatic Tomorrow selected while the calendar refresh is pending",async()=>{
 vi.setSystemTime(new Date(2026,10,9,21));
 let calls=0,finish!: (r:Response)=>void;
 vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{
  const url=String(input);
  if(url.startsWith("/api/calendar/google?")){
   if(++calls>1)return new Promise<Response>(resolve=>{finish=resolve;});
   return response({events:[{id:"tomorrow-stable",title:"Tomorrow appointment",startsAt:new Date(2026,10,10,10).toISOString(),allDay:false}]});
  }
  return successResponse(url);
 }));
 renderToday(managerValue({userId:"stable-default-schedule"}));
 const schedule=screen.getByRole("region",{name:"Schedule"}),tomorrow=within(schedule).getByRole("button",{name:"Tomorrow"});
 await waitFor(()=>expect(tomorrow).toHaveAttribute("aria-pressed","true"));
 await userEvent.click(screen.getByRole("button",{name:"Refresh"}));
 await waitFor(()=>expect(calls).toBe(2));
 expect(tomorrow).toHaveAttribute("aria-pressed","true");
 await act(async()=>finish(response({events:[]})));
 expect(tomorrow).toHaveAttribute("aria-pressed","true");
});
it("shows new mail before older mail pages and unrelated sources settle", async () => {
  const refreshed = { ...email, id: "refreshed", subject: "Refreshed request" };
  let refreshing = false;
  let finishMail!: (result: Response) => void;
  let finishProposals!: (result: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("/api/email/messages?")) {
      if (!refreshing) return response({ messages: [email] });
      if (url.includes("cursor=")) return new Promise<Response>(resolve => { finishMail = resolve; });
      return response({ messages: [refreshed], nextCursor: "older" });
    }
    if (refreshing && url === "/api/review") {
      return new Promise<Response>(resolve => { finishProposals = resolve; });
    }
    return successResponse(url);
  }));
  renderToday();
  const feed = within(screen.getByRole("region", { name: "From Mina" }));
  await feed.findByText(email.subject);
  const refresh = screen.getByRole("button", { name: "Refresh" });
  await waitFor(() => expect(refresh).toBeEnabled());
  const previousCount = feed.getByRole("tab", { name: /^All / }).textContent;
  refreshing = true;
  await userEvent.click(refresh);
  await waitFor(() => expect(finishMail).toBeTypeOf("function"));
  expect(feed.getByText(email.subject)).toBeVisible();
  expect(feed.getByText(refreshed.subject)).toBeVisible();

  await act(async () => finishMail(response({ messages: [{ ...refreshed, id: "older", subject: "Older refreshed request" }] })));
  expect(feed.queryByText(email.subject)).not.toBeInTheDocument();
  expect(feed.getByText("Older refreshed request")).toBeVisible();

  await act(async () => finishProposals(successResponse("/api/review")));
  expect(feed.getByText(refreshed.subject)).toBeVisible();
  expect(feed.getByText("Older refreshed request")).toBeVisible();
  expect(feed.queryByText(email.subject)).not.toBeInTheDocument();
  expect(feed.getByRole("tab", { name: /^All / })).not.toHaveTextContent(previousCount!);
});

it("refreshes only the first mail page after a mailbox change", async () => {
  const fresh = { ...email, id: "live-mail", subject: "New request from the mailbox" };
  let incoming = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (incoming && url.startsWith("/api/email/messages?")) {
      if (url.includes("cursor=")) throw new Error("A fresh update should not query historical pages");
      return response({ messages: [fresh], nextCursor: "older" });
    }
    return successResponse(url);
  });
  vi.stubGlobal("fetch", fetcher);
  renderToday();
  const feed = within(screen.getByRole("region", { name: "From Mina" }));
  await feed.findByText(email.subject);
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
  const previous = fetcher.mock.calls.length;
  incoming = true;

  await act(async () => window.dispatchEvent(new Event("email-conversation-changed")));

  expect(await feed.findByText(fresh.subject)).toBeVisible();
  expect(feed.getByText(email.subject)).toBeVisible();
  const newReads = fetcher.mock.calls.slice(previous).map(([url]) => String(url));
  expect(newReads.filter(url => url.startsWith("/api/email/messages?"))).toHaveLength(1);
  expect(newReads).not.toContain("/api/review");
});

it("shows the first mail page while the remaining attention pages are pending", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/email/messages?")) {
      if (new URL(url, "http://localhost").searchParams.has("cursor")) return new Promise<Response>(resolve => { finish = resolve; });
      return Promise.resolve(response({ messages: [email], nextCursor: "next", counts: emptyInboxCounts() }));
    }
    return Promise.resolve(successResponse(url));
  }));
  renderToday();
  try {
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(screen.getByText("Question about deadline")).toBeVisible();
  } finally {
    if (finish) await act(async () => { finish(response({ messages: [], counts: emptyInboxCounts() })); });
  }
});
it("reconciles the review queue when a replacement proposal completes before background refresh",async()=>{
 let approved=false;
 const fetcher=vi.fn(async(input:string|URL|Request)=>{
  const url=String(input);
  if(url==="/api/review")return response({packets:approved?[]:[proposal]});
  return successResponse(url);
 });
 vi.stubGlobal("fetch",fetcher);renderToday();
 const reviews=screen.getByRole("region",{name:"From Mina"});
 expect(await within(reviews).findByText(proposal.title)).toBeInTheDocument();
 approved=true;
 act(()=>window.dispatchEvent(new CustomEvent("albarque:proposal-resolved",{detail:{
  ownerId:"user-1",id:"replacement-proposal",title:proposal.title,status:"approved",updatedAt:new Date().toISOString()
 }})));
 await waitFor(()=>expect(within(reviews).queryByText(proposal.title)).not.toBeInTheDocument());
});

it("removes a resolved proposal when a review change arrives during the Today refresh cooldown", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  let pending = true;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/review") return response({ packets: pending ? [proposal] : [] });
    return successResponse(url);
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    renderToday();
    const reviews = within(screen.getByRole("region", { name: "From Mina" }));
    expect(await reviews.findByText(proposal.title)).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());

    // Contextual Updates approval removes the item from the review queue and emits this event.
    pending = false;
    act(() => window.dispatchEvent(new Event("contextual-review-changed")));

    await waitFor(() => expect(reviews.queryByText(proposal.title)).not.toBeInTheDocument());
  } finally {
    clock.mockRestore();
  }
});

// Preserve Testing Library's own short polling intervals; capture product ticks only.
function captureTodayRefreshIntervals() {
  const realInterval = window.setInterval.bind(window);
  const realClear = window.clearInterval.bind(window);
  const live = new Map<number, { delay: number; callback: () => void }>();
  let nextId = -1;
  vi.spyOn(window, "setInterval").mockImplementation(((callback: () => void, delay: number) => {
    if (delay !== 60_000 && delay !== 90_000) return realInterval(callback, delay);
    const id = nextId--;
    live.set(id, { delay, callback });
    return id;
  }) as typeof window.setInterval);
  vi.spyOn(window, "clearInterval").mockImplementation(id => {
    if (!live.delete(Number(id))) realClear(id);
  });
  return (delay: number) => { for (const timer of [...live.values()]) if (timer.delay === delay) timer.callback(); };
}
describe("Today refresh ownership", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("shares one Updates read when the 60s and 90s refreshes coincide", async () => {
    const tick = captureTodayRefreshIntervals();
    const fetcher = vi.fn(async (input: string | URL | Request) => successResponse(String(input)));
    vi.stubGlobal("fetch", fetcher);
    const view = renderToday();
    try {
      await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
      const historyCalls = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/manager/updates/history")).length;
      expect(historyCalls()).toBe(1);
      vi.setSystemTime(new Date(Date.now() + 180_000));
      await act(async () => { tick(60_000); tick(90_000); });
      await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
      expect(historyCalls()).toBe(2);
    } finally { view.unmount(); }
  });

  it("does not fetch hidden Updates on a timer or change event and refreshes once on return", async () => {
    const tick = captureTodayRefreshIntervals();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const fetcher = vi.fn(async (input: string | URL | Request) => successResponse(String(input)));
    vi.stubGlobal("fetch", fetcher);
    const view = renderToday();
    try {
      await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
      const historyCalls = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/manager/updates/history")).length;
      const before = historyCalls();
      hidden.mockReturnValue(true);
      vi.setSystemTime(new Date(Date.now() + 180_000));
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        tick(60_000); tick(90_000);
        window.dispatchEvent(new Event("albarque:updates-changed"));
      });
      expect(historyCalls()).toBe(before);
      hidden.mockReturnValue(false);
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(historyCalls()).toBe(before + 1));
    } finally { view.unmount(); }
  });

  it("backs off idle history reads while delivering new publications and badge changes", async () => {
    const tick = captureTodayRefreshIntervals();
    const originalTime = Date.now();
    const owner = "today-idle-badge-owner";
    const counts: number[] = [];
    const badge = (event: Event) => {
      const { owner: eventOwner, count } = (event as CustomEvent<{ owner: string; count: number }>).detail;
      if (eventOwner === owner) counts.push(count);
    };
    const readAt = new Date(originalTime - 60_000).toISOString();
    let messages: unknown[] = [];
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/manager/updates/history")) return response({ messages, readAt, nextCursor: null });
      if (url.startsWith("/api/manager/updates?")) return response({ conversationId: "updates-conversation", readAt, unread: messages.length, dismissedEventIds: [] });
      return successResponse(url);
    });
    window.addEventListener(todayUnreadEvent, badge);
    vi.stubGlobal("fetch", fetcher);
    const view = renderToday(managerValue({ userId: owner }));
    const historyCalls = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/manager/updates/history")).length;
    try {
      await waitFor(() => expect(historyCalls()).toBe(1));
      for (let elapsed = 60_000; elapsed <= 360_000; elapsed += 60_000) {
        vi.setSystemTime(new Date(originalTime + elapsed));
        await act(async () => tick(60_000));
      }
      expect(historyCalls()).toBe(6); // Mount, four regular ticks, one idle fallback.
      messages = [{ id: "idle-update", role: "assistant", body: "", createdAt: new Date().toISOString(),
        calendarGap: futureGap("idle-email", "New idle update"),
        updateFinding: { id: "idle-update", summary: "New idle update", significance: "New information", nextStep: "Review the response", urgent: false, sources: [] } }];
      await act(async () => window.dispatchEvent(new Event("albarque:updates-changed")));
      expect(await screen.findByText("New idle update")).toBeVisible();
      await waitFor(() => expect(counts.at(-1)).toBe(1));
      vi.setSystemTime(new Date(originalTime + 425_000));
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown")));
      expect(historyCalls()).toBe(8);
    } finally {
      window.removeEventListener(todayUnreadEvent, badge);
      view.unmount();
    }
  });

  it("reconciles one Updates snapshot for a visible change event", async () => {
    captureTodayRefreshIntervals();
    const fetcher = vi.fn(async (input: string | URL | Request) => successResponse(String(input)));
    vi.stubGlobal("fetch", fetcher);
    const view = renderToday();
    try {
      await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
      const historyCalls = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/manager/updates/history")).length;
      const before = historyCalls();
      vi.setSystemTime(new Date(Date.now() + 2_000));
      await act(async () => window.dispatchEvent(new Event("albarque:updates-changed")));
      await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
      expect(historyCalls()).toBe(before + 1);
    } finally { view.unmount(); }
  });
});

it("keeps Updates settled during an independent 90s source refresh", async () => {
  const tick = captureTodayRefreshIntervals();
  const fetcher = vi.fn(async (input: string | URL | Request) => successResponse(String(input)));
  vi.stubGlobal("fetch", fetcher);
  const view = renderToday();
  try {
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    const before = fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/manager/updates/history")).length;
    vi.setSystemTime(new Date(Date.now() + 90_000));
    await act(async () => tick(90_000));
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/manager/updates/history"))).toHaveLength(before);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  } finally { view.unmount(); vi.restoreAllMocks(); }
});
describe("Today Updates freshness and badges", () => {
  const publication = (id: string) => ({
    id, role: "assistant", body: "", createdAt: new Date().toISOString(),
    calendarGap: futureGap(id+"-email",id),
    updateFinding: { id, summary: id, significance: "New information", nextStep: "Review the response", urgent: false, sources: [] },
  });
  function unrelatedSources(url: string) {
    if (url === "/api/projects/attention") return response({ projects: [] });
    if (url === "/api/review") return response({ packets: [] });
    if (url.startsWith("/api/email/messages?")) return response({ messages: [], counts: emptyInboxCounts() });
    return successResponse(url);
  }
  afterEach(() => { vi.restoreAllMocks(); });

  it("refreshes the first mail page while Today is inactive and reads older pages on entry", async () => {
    const tick = captureTodayRefreshIntervals();
    const realTimeout = window.setTimeout.bind(window);
    let startBackground!: () => void;
    vi.spyOn(window, "setTimeout").mockImplementation(((callback: () => void, delay?: number) => {
      if (delay !== 15_000) return realTimeout(callback, delay);
      startBackground = callback;
      return undefined;
    }) as typeof window.setTimeout);
    const reads: Array<string | null> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.startsWith("/api/email/messages?")) return successResponse(url);
      const cursor = new URL(url, "http://localhost").searchParams.get("cursor");
      reads.push(cursor);
      return cursor
        ? response({ messages: [{ ...email, id: "older-request", subject: "An older obligation" }] })
        : response({ messages: [email], nextCursor: "older-page" });
    }));
    const view = (active: boolean) => (
      <ManagerWorkspaceContext.Provider value={managerValue({ userId: "today-background-mail-owner" })}>
        <ToastProvider><Today active={active} /></ToastProvider>
      </ManagerWorkspaceContext.Provider>
    );
    const rendered = renderWithIntl(view(false));
    await act(async () => startBackground());
    expect(reads).toEqual([null]);

    vi.setSystemTime(new Date(Date.now() + 90_000));
    await act(async () => tick(90_000));
    expect(reads).toEqual([null, null]);

    rendered.rerender(view(true));
    expect(await screen.findByText("An older obligation")).toBeVisible();
    expect(reads).toEqual([null, null, null, "older-page"]);
  });

  it("keeps the global badge current while Today is inactive and preserves seen state on return", async () => {
    const tick = captureTodayRefreshIntervals();
    let rows = [publication("First publication")];
    const initialReadAt = new Date(Date.now() - 60_000).toISOString();
    const counts: number[] = [];
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{owner:string;count:number}>).detail;
      if (detail.owner === "today-refresh-badge-owner") counts.push(detail.count);
    };
    window.addEventListener(todayUnreadEvent, listener);
    const fetcher = vi.fn(async (input: string | URL | Request) => String(input).startsWith("/api/manager/updates/history")
      ? response({ messages: rows, readAt: initialReadAt, nextCursor: null })
      : String(input).startsWith("/api/manager/updates?") ? response({ conversationId: "updates-conversation", readAt: initialReadAt, unread: rows.length, dismissedEventIds: [] })
      : unrelatedSources(String(input)));
    vi.stubGlobal("fetch", fetcher);
    let changeActivity!: (value: boolean) => void;
    function Harness() {
      const [active, setActive] = useState(true); changeActivity = setActive;
      return <section hidden={!active}><Today active={active} /></section>;
    }
    const view = renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue({userId:"today-refresh-badge-owner"})}><ToastProvider><Harness /></ToastProvider></ManagerWorkspaceContext.Provider>);
    try {
      await screen.findByText("First publication");
      await waitFor(() => expect(counts.at(-1)).toBe(1));
      await act(async () => changeActivity(false));
      rows = [publication("Second publication"), ...rows];
      vi.setSystemTime(new Date(Date.now() + 90_000));
      await act(async () => tick(90_000));
      await waitFor(() => expect(counts.at(-1)).toBe(2));
      await act(async () => changeActivity(true));
      expect(await screen.findByText("Second publication")).toBeVisible();
      // Reading an item acknowledges the same owner-scoped badge state.
      await userEvent.click(screen.getByText("Second publication"));
      await waitFor(() => expect(counts.at(-1)).toBe(1));
      await act(async () => tick(60_000));
      expect(counts.at(-1)).toBe(1);
    } finally { view.unmount(); window.removeEventListener(todayUnreadEvent, listener); }
  });

  it("serializes slow reads and reconciles one follow-up for changes during the read", async () => {
    const tick = captureTodayRefreshIntervals();
    let reads = 0;
    let resolveHistory!: (value: Response) => void;
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      if (String(input).startsWith("/api/manager/updates/history")) {
        reads++;
        if (reads === 2) return new Promise<Response>(resolve => { resolveHistory = resolve; });
        return response({ messages: [publication(reads === 1 ? "First publication" : "Fresh publication")] });
      }
      return unrelatedSources(String(input));
    });
    vi.stubGlobal("fetch", fetcher);
    const view = renderToday();
    try {
      await screen.findByText("First publication");
      await act(async () => tick(60_000));
      expect(reads).toBe(2);
      await act(async () => {
        tick(60_000);
        window.dispatchEvent(new Event("albarque:updates-changed"));
        window.dispatchEvent(new Event("albarque:updates-changed"));
      });
      expect(reads).toBe(2);
      await act(async () => resolveHistory(response({ messages: [publication("Stale publication")] })));
      expect(await screen.findByText("Fresh publication")).toBeVisible();
      expect(screen.queryByText("Stale publication")).not.toBeInTheDocument();
      expect(reads).toBe(3);
    } finally { view.unmount(); }
  });

  it("keeps the last successful feed and badge through failure, then retries", async () => {
    const tick = captureTodayRefreshIntervals();
    let fail = false;
    const counts: number[] = [];
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{owner:string;count:number}>).detail;
      if (detail.owner === "today-refresh-retry-owner") counts.push(detail.count);
    };
    window.addEventListener(todayUnreadEvent, listener);
    const fetcher = vi.fn(async (input: string | URL | Request) => String(input).startsWith("/api/manager/updates/history")
      ? fail ? response({ error: "Unavailable" }, 503) : response({ messages: [publication("Retained publication")] })
      : unrelatedSources(String(input)));
    vi.stubGlobal("fetch", fetcher);
    const view = renderToday(managerValue({userId:"today-refresh-retry-owner"}));
    try {
      await screen.findByText("Retained publication");
      await waitFor(() => expect(counts.at(-1)).toBe(1));
      fail = true;
      await act(async () => tick(60_000));
      expect(screen.getByText("Retained publication")).toBeVisible();
      expect(counts.at(-1)).toBe(1);
      fail = false;
      await act(async () => tick(60_000));
      expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
      expect(screen.getByText("Retained publication")).toBeVisible();
      expect(counts.at(-1)).toBe(1);
    } finally { view.unmount(); window.removeEventListener(todayUnreadEvent, listener); }
  });
  it("ignores an old owner's late history response", async () => {
    captureTodayRefreshIntervals();
    let resolveHistory!: (value: Response) => void;
    let reads = 0;
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      if (String(input).startsWith("/api/manager/updates/history")) {
        if (++reads === 1) return new Promise<Response>(resolve => { resolveHistory = resolve; });
        return response({ messages: [publication("New owner's publication")] });
      }
      return unrelatedSources(String(input));
    });
    vi.stubGlobal("fetch", fetcher);
    let changeOwner!: (value: string) => void;
    function Harness() {
      const [owner, setOwner] = useState("first-owner"); changeOwner = setOwner;
      return <ManagerWorkspaceContext.Provider value={managerValue({userId:owner})}><ToastProvider><Today /></ToastProvider></ManagerWorkspaceContext.Provider>;
    }
    const view = renderWithIntl(<Harness />);
    try {
      await waitFor(() => expect(reads).toBe(1));
      await act(async () => changeOwner("second-owner"));
      expect(await screen.findByText("New owner's publication")).toBeVisible();
      await act(async () => resolveHistory(response({ messages: [publication("Private old publication")] })));
      expect(screen.queryByText("Private old publication")).not.toBeInTheDocument();
      expect(screen.getByText("New owner's publication")).toBeVisible();
    } finally { view.unmount(); }
  });
});

it("honors a read marker advanced by history after the metadata request", async () => {
  const tick = captureTodayRefreshIntervals();
  const owner = "today-read-marker-owner";
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("/api/manager/updates/history")) return response({
      readAt: new Date(Date.now() + 1_000).toISOString(), nextCursor: null,
      messages: [{ id: "already-read-publication", role: "assistant", body: "", createdAt: new Date().toISOString(),
        calendarGap: futureGap("already-read-email", "Already read publication"),
        updateFinding: { id: "already-read", summary: "Already read publication", significance: "", nextStep: "", urgent: false, sources: [] } }],
    });
    if (url === "/api/projects/attention") return response({ projects: [] });
    if (url === "/api/review") return response({ packets: [] });
    if (url.startsWith("/api/email/messages?")) return response({ messages: [], counts: emptyInboxCounts() });
    return successResponse(url);
  });
  vi.stubGlobal("fetch", fetcher);
  const view = renderToday(managerValue({userId:owner}));
  const snapshot = () => JSON.parse(window.localStorage.getItem("albarque:today-state:v1:" + owner) ?? "null")?.cards.updates;
  try {
    await screen.findByText("Already read publication");
    await waitFor(() => expect(snapshot()?.ids).toContain("already-read-publication"));
    expect(snapshot().unseen).toEqual([]);
    await act(async () => tick(60_000));
    expect(snapshot().unseen).toEqual([]);
  } finally { view.unmount(); vi.restoreAllMocks(); }
});

it("offers review before adding invited or confirmed calendar events and preserves their saved context", async () => {
  const packets = [
    { title: "Joint dinner", summary: "You confirmed attendance. The reservation time is pending.", day: "2026-12-01", action: "Review calendar entry" },
    { title: "Supporter party (Invitation)", summary: "You were invited. Attendance is unconfirmed.", day: "2026-12-02", action: "Review invitation" },
  ].map(({ title, summary, day, action }, i) => ({
    packet: { ...proposal, id: "calendar-" + i, title: "Create calendar item: " + title, summary,
      mutations: [{ id: "mutation-" + i, kind: "create_calendar_item", calendarItem: { title, allDay: true, startsAt: day } }] },
    action, title,
  }));
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/review") return response({ packets: packets.map(item => item.packet) });
    return successResponse(String(input));
  });
  vi.stubGlobal("fetch", fetcher);
  renderToday();
  const feed = screen.getByRole("region", { name: "From Mina" });
  for (const [i, { packet, title, action }] of packets.entries()) {
    const row = await within(feed).findByRole("button", { name: new RegExp(action) });
    expect(row).toHaveTextContent(title);
    expect(row).toHaveTextContent("Dec " + (i + 1));
    expect(row).toHaveTextContent(packet.summary);
    expect(row).not.toHaveTextContent("Create calendar item:");
  }
  await userEvent.click(within(feed).getByRole("button", { name: /Review invitation/ }));
  expect(await screen.findByRole("dialog")).toBeVisible();
});

it.each(["Which cases still need verification?", ""])("shows a handoff with no next step and status %j", async status => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/projects/attention") return response({ projects: [{
      id: "paper", title: "Research paper", kind: "other", status: "active", goalIds: [], summary: "",
      updatedAt: "2026-11-07T12:00:00Z", milestones: [],
      handoff: { state: "needs_review", status, nextStep: null, sourceIds: ["mail-1"] },
    }] });
    return successResponse(String(input));
  }));
  renderToday();
  const work = screen.getByRole("region", { name: "Do next" });
  const row = await within(work).findByRole("button", { name: /Research paper.*Review handoff/ });
  if (status) expect(row).toHaveTextContent(status);
  expect(row.textContent?.match(/Review handoff/g)).toHaveLength(1);
  expect(row).toHaveTextContent("Project updated Nov 7");
  await userEvent.click(row);
  expect(await screen.findByRole("button", { name: "Read source email" })).toBeVisible();
});
