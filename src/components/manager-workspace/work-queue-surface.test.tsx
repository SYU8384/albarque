import { NextIntlClientProvider } from "next-intl";
import React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManagerWorkspaceContext, type ManagerWorkspaceValue } from "./ManagerWorkspaceProvider";
import WorkQueueSurface from "./work-queue-surface";
import { ToastProvider } from "@/components/primitives/Toast";
import type { EmailTriageV2, RoutedEmailMessage } from "@/lib/types";
import enMessages from "@/messages/en.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/work",
  useSearchParams: () => new URLSearchParams()
}));

function makeTriage(overrides: Partial<EmailTriageV2> = {}): EmailTriageV2 {
  return {
    queue: "fyi",
    priority: "medium",
    disposition: "inbox",
    flags: [],
    reason: "Test triage",
    summary: "Test summary",
    suggestedAction: "Reply soon.",
    labels: [],
    suggestedLabels: [],
    dismissedLabels: [],
    source: "fallback",
    userLockedFields: [],
    version: 2,
    ...overrides
  };
}

function queueMessage(id: string, subject: string, overrides: Partial<RoutedEmailMessage> = {}): RoutedEmailMessage {
  return {
    id,
    provider: "gmail",
    fromEmail: "sender@example.com",
    sender: `Sender <${id}@example.com>`,
    recipients: ["route@example.com"],
    subject,
    preview: `${subject} preview`,
    cardPreview: `${subject} preview`,
    cardContentFlags: [],
    triage: makeTriage(),
    verificationMatched: false,
    attachments: [],
    receivedAt: "2026-07-18T00:00:00.000Z",
    workQueueStatus: "active",
    workQueueAddedAt: "2026-07-18T00:00:00.000Z",
    ...overrides
  };
}

function makeManagerValue(): ManagerWorkspaceValue {
  return { userId: "user-1" } as unknown as ManagerWorkspaceValue;
}

function renderSurface() {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <ToastProvider>
        <ManagerWorkspaceContext.Provider value={makeManagerValue()}>
          <WorkQueueSurface />
        </ManagerWorkspaceContext.Provider>
      </ToastProvider>
    </NextIntlClientProvider>
  );
}

type LaneFixtures = {
  queue: RoutedEmailMessage[];
  deferred: RoutedEmailMessage[];
  done: RoutedEmailMessage[];
  waiting: RoutedEmailMessage[];
  jobs: unknown[];
};

function stubQueueFetch(fixtures: LaneFixtures) {
  const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/email/action-jobs")) {
      if (init?.method === "POST") {
        return Promise.resolve(new Response(JSON.stringify({ jobs: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ jobs: fixtures.jobs }), { status: 200 }));
    }
    if (url.startsWith("/api/email/messages?")) {
      if (url.includes("view=waiting")) {
        return Promise.resolve(new Response(JSON.stringify({ messages: fixtures.waiting }), { status: 200 }));
      }
      if (url.includes("work_queue=deferred")) {
        return Promise.resolve(new Response(JSON.stringify({ messages: fixtures.deferred }), { status: 200 }));
      }
      if (url.includes("work_queue=done")) {
        return Promise.resolve(new Response(JSON.stringify({ messages: fixtures.done }), { status: 200 }));
      }
      if (url.includes("work_queue=active")) {
        return Promise.resolve(new Response(JSON.stringify({ messages: fixtures.queue }), { status: 200 }));
      }
    }
    return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/work");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WorkQueueSurface", () => {
  it("renders lanes with emails in the right lane from mocked responses", async () => {
    stubQueueFetch({
      queue: [queueMessage("m-queue", "Queue subject")],
      deferred: [queueMessage("m-deferred", "Deferred subject", { workQueueStatus: "deferred" })],
      done: [queueMessage("m-done", "Done subject", { workQueueStatus: "done" })],
      waiting: [queueMessage("m-waiting", "Waiting subject", { triage: makeTriage({ queue: "waiting" }) })],
      jobs: []
    });

    renderSurface();

    const queueLane = await screen.findByRole("region", { name: "Queue" });
    expect(within(queueLane).getByText("Queue subject")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Deferred" })).getByText("Deferred subject")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Done" })).getByText("Done subject")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Waiting" })).getByText("Waiting subject")).toBeInTheDocument();
  });

  it("renders processing jobs as action cards with the sender and subject of the queued message", async () => {
    stubQueueFetch({
      queue: [queueMessage("m-queue", "Queued subject")],
      deferred: [],
      done: [],
      waiting: [],
      jobs: [{
        id: "job-1",
        messageId: "m-queue",
        actionType: "reply",
        status: "running",
        instructions: null,
        draftId: null,
        reviewBatchId: null,
        noteId: null,
        error: null,
        createdAt: "2026-07-18T01:00:00.000Z",
        updatedAt: "2026-07-18T01:00:00.000Z"
      }]
    });

    renderSurface();

    const processing = await screen.findByRole("region", { name: "Processing" });
    expect(within(processing).getByText("Draft reply")).toBeInTheDocument();
    expect(within(processing).getByText(/Queued subject/)).toBeInTheDocument();
    expect(within(processing).getByText("Running")).toBeInTheDocument();
  });

  it("derives badge states from jobs and triage suggestions", async () => {
    stubQueueFetch({
      queue: [
        queueMessage("m-suggested", "Suggested reply", { triage: makeTriage({ queue: "needs_reply" }) }),
        queueMessage("m-done-badge", "Finished research")
      ],
      deferred: [],
      done: [],
      waiting: [],
      jobs: [{
        id: "job-2",
        messageId: "m-done-badge",
        actionType: "research",
        status: "succeeded",
        instructions: null,
        draftId: null,
        reviewBatchId: null,
        noteId: "note-1",
        error: null,
        createdAt: "2026-07-18T01:00:00.000Z",
        updatedAt: "2026-07-18T01:00:00.000Z"
      }]
    });

    renderSurface();

    const queueLane = await screen.findByRole("region", { name: "Queue" });
    const suggestedBadge = within(queueLane).getByTitle("Draft reply: suggested");
    expect(suggestedBadge).toHaveClass("om-action-badge--suggested");
    expect(within(queueLane).getByTitle("Research: done")).toHaveClass("om-action-badge--done");
    expect(within(queueLane).getAllByTitle("Add to calendar: not started")[0]).toHaveClass("om-action-badge--none");
    expect(suggestedBadge).toBeInTheDocument();
  });

  it("posts selected actions and instructions to /api/email/action-jobs", async () => {
    const fetchMock = stubQueueFetch({
      queue: [queueMessage("m-run", "Run target")],
      deferred: [],
      done: [],
      waiting: [],
      jobs: []
    });
    const user = userEvent.setup();

    renderSurface();

    await user.click(await screen.findByRole("checkbox", { name: "Select Run target" }));
    await user.click(screen.getByRole("button", { name: "Draft reply" }));
    await user.type(screen.getByPlaceholderText("Optional instructions for these actions…"), "Be brief");
    await user.click(screen.getByRole("button", { name: "Run" }));

    await waitFor(() => {
      const runCall = fetchMock.mock.calls.find(([input, init]) =>
        String(input) === "/api/email/action-jobs" && (init as RequestInit | undefined)?.method === "POST"
      );
      expect(runCall).toBeTruthy();
      expect(JSON.parse(String((runCall?.[1] as RequestInit).body))).toEqual({
        message_ids: ["m-run"],
        actions: ["reply"],
        instructions: "Be brief"
      });
    });
  });

  it("defers a queue card via the commands endpoint and moves it on refetch", async () => {
    const message = queueMessage("m-defer", "Defer me");
    const fixtures: LaneFixtures = {
      queue: [message],
      deferred: [],
      done: [],
      waiting: [],
      jobs: []
    };
    const baseFetch = stubQueueFetch(fixtures);
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/email/messages/m-defer/commands" && init?.method === "POST") {
        fixtures.queue = [];
        fixtures.deferred = [{ ...message, workQueueStatus: "deferred" }];
        return Promise.resolve(new Response(JSON.stringify({ message: { ...message, workQueueStatus: "deferred" } }), { status: 200 }));
      }
      return baseFetch(input, init);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderSurface();

    const queueLane = await screen.findByRole("region", { name: "Queue" });
    await user.click(within(queueLane).getByRole("button", { name: "Defer" }));

    await waitFor(() => {
      const commandCall = fetchMock.mock.calls.find(([input]) => String(input) === "/api/email/messages/m-defer/commands");
      expect(commandCall).toBeTruthy();
      expect(JSON.parse(String((commandCall?.[1] as RequestInit).body))).toMatchObject({ command: "defer_work_queue" });
    });

    await waitFor(() => {
      expect(within(screen.getByRole("region", { name: "Deferred" })).getByText("Defer me")).toBeInTheDocument();
    });
    expect(within(screen.getByRole("region", { name: "Queue" })).queryByText("Defer me")).not.toBeInTheDocument();
  });

  it("shows empty-state copy when lanes are empty", async () => {
    stubQueueFetch({ queue: [], deferred: [], done: [], waiting: [], jobs: [] });

    renderSurface();

    expect(await screen.findByText(/Nothing in the queue/)).toBeInTheDocument();
    expect(screen.getByText("No actions running.")).toBeInTheDocument();
    expect(screen.getByText("No deferred emails.")).toBeInTheDocument();
    expect(screen.getByText("No completed emails yet.")).toBeInTheDocument();
  });
});
