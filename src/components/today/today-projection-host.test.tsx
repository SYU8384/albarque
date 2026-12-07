import { useContext } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { initialWorkspace } from "@/lib/sample-workspace";
import type { ReviewPacketSummary } from "@/lib/types";
import { ManagerWorkspaceContext, type ManagerWorkspaceValue } from "../manager-workspace/ManagerWorkspaceProvider";
import { TodayUnseenCountContext, useOptionalTodayProjection, useTodayProjectionActivation } from "./today-projection-context";
import { TodayProjectionProvider } from "./today-projection-provider";
import type { TodaySourceReads } from "./today-source-loader";

const manager = (userId = "host-owner") => ({
  userId, assistantName: "Mina",
  workspace: { ...initialWorkspace, tasks: [{ id: "t1", title: "Saved to-do", status: "open", sourceType: "update", updatedAt: "2026-11-08T00:00:00Z" }], calendarItems: [] },
}) as unknown as ManagerWorkspaceValue;

/** The Today sources, held in memory: no request is made. */
function memoryReads() {
  return {
    proposals: vi.fn(async () => [] as ReviewPacketSummary[]),
    projects: vi.fn(async () => []),
    calendar: vi.fn(async () => []),
    inboxFirstPage: vi.fn(async () => ({ messages: [], nextCursor: null })),
    inboxAll: vi.fn(async () => []),
    emailDetail: vi.fn(async () => { throw new Error("no pinned mail"); }),
    updatesState: vi.fn(async () => ({ conversationId: "", readAt: "1970-01-01", dismissedEventIds: [] as string[] })),
    updatesHistory: vi.fn(async () => ({ messages: [], nextCursor: null, conversationId: "", readAt: "1970-01-01" })),
  } satisfies TodaySourceReads;
}

function Probe({ activate }: { activate?: boolean | null }) {
  useTodayProjectionActivation(activate === undefined ? null : activate);
  const host = useOptionalTodayProjection();
  const badge = useContext(TodayUnseenCountContext);
  return <p>{host ? `rows:${host.projection.doNextCount} proposals:${host.projection.activeProposals.length} badge:${badge?.owner}:${badge?.count} failed:${host.failed.proposals}` : "no host"}</p>;
}

let reads: ReturnType<typeof memoryReads>;
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.localStorage.clear();
  reads = memoryReads();
  // Nothing in this file should reach the network: the sources come from `reads`.
  fetcher = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
});

const tree = (activate?: boolean | null, value = manager()) => (
  <ManagerWorkspaceContext.Provider value={value}>
    <TodayProjectionProvider reads={() => reads}><Probe activate={activate} /></TodayProjectionProvider>
  </ManagerWorkspaceContext.Provider>
);

it("stays idle and reads nothing until something switches it on", async () => {
  renderWithIntl(tree());
  // The projection loads in its own chunk, so there is no host on the first render.
  expect(screen.getByText("no host")).toBeInTheDocument();
  // Workspace data needs no read, so once it arrives the projection already reflects it.
  expect(await screen.findByText("rows:1 proposals:0 badge:host-owner:0 failed:false")).toBeInTheDocument();
  await act(async () => { await Promise.resolve(); });
  for (const read of Object.values(reads)) expect(read).not.toHaveBeenCalled();
});

it("loads the Today sources through the injected reads once a descendant opens it, and goes quiet when released", async () => {
  reads.proposals.mockResolvedValue([{ id: "p1", status: "pending", updatedAt: "2026-11-09T01:00:00Z", source: { type: "manual" }, mutations: [] } as unknown as ReviewPacketSummary]);
  const view = renderWithIntl(tree(true));
  await waitFor(() => expect(screen.getByText(/proposals:1/)).toBeInTheDocument());
  for (const name of ["proposals", "projects", "calendar", "inboxAll", "updatesState"] as const) {
    expect(reads[name], name).toHaveBeenCalledTimes(1);
  }

  view.rerender(tree(null));
  await act(async () => { await Promise.resolve(); });
  const settled = Object.values(reads).map(read => read.mock.calls.length);
  await act(async () => { window.dispatchEvent(new Event("albarque:updates-changed")); window.dispatchEvent(new Event("email-conversation-changed")); });
  expect(Object.values(reads).map(read => read.mock.calls.length)).toEqual(settled);
  expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/review") || String(url).startsWith("/api/projects"))).toEqual([]);
});

it("reports a failed source by name, leaving the wording to the page", async () => {
  reads.proposals.mockRejectedValue(new Error("down"));
  renderWithIntl(tree(true));
  await waitFor(() => expect(screen.getByText(/failed:true/)).toBeInTheDocument());
});
