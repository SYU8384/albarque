import { useEffect, type ComponentType } from "react";
import { render, screen, within, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Node, Edge } from "@xyflow/react";
import messages from "@/messages/en.json";
import type { EmailConversationMessage } from "@/lib/types";
import EmailConversationGraph from "./EmailConversationGraph";

const flow = vi.hoisted(() => ({ fitView: vi.fn(), nodes: [] as Node[], edges: [] as Edge[] }));
vi.mock("@xyflow/react", () => ({
  ReactFlow: ({ nodes, edges, nodeTypes, onInit }: { nodes: Node[]; edges: Edge[];
    nodeTypes: Record<string, ComponentType<{ data: Node["data"] }>>;
    onInit: (instance: { fitView: typeof flow.fitView }) => void }) => {
    flow.nodes = nodes; flow.edges = edges;
    useEffect(() => { onInit({ fitView: flow.fitView }); }, []);
    return <div>{nodes.map(node => {
      const Component = nodeTypes[node.type!];
      return <div key={node.id} data-testid={node.id} className={node.className}><Component data={node.data} /></div>;
    })}</div>;
  },
  Handle: () => null, Background: () => null, Controls: () => null,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  MarkerType: { ArrowClosed: "arrowclosed" },
}));

const mail = (id: string, day: number, parent?: string): EmailConversationMessage => ({
  id, source: "stored", kind: "inbound", fromLabel: id, fromEmail: `${id}@example.org`,
  toEmails: [], subject: "Research", bodyText: `Current ${id}.`, summary: `Saved ${id} summary.`,
  occurredAt: `2026-10-${day}T01:00:00Z`, messageHeaderId: id, inReplyTo: parent,
});
const emails = [mail("a", 13), mail("b", 14, "a"), mail("c", 17),
  { ...mail("draft", 18), source: "draft" as const, kind: "draft" as const }];
beforeEach(() => {
  flow.fitView.mockClear();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});
afterEach(() => vi.unstubAllGlobals());
function fixture(selected = "a", onSelect = vi.fn(), thread = emails) {
  return <NextIntlClientProvider locale="en" timeZone="Asia/Tokyo" messages={messages}>
    <EmailConversationGraph messages={thread} selected={selected} opened="a" highlighted={[]}
      onSelect={onSelect} onFullScreen={vi.fn()} fullScreen={false} />
  </NextIntlClientProvider>;
}
it("places saved captions inside the graph and links every verified source, excluding drafts", () => {
  render(fixture());
  const summary = screen.getByTestId("summary:a");
  expect(summary).toHaveTextContent("Saved a summary.");
  expect(summary).toHaveTextContent("Saved b summary.");
  expect(summary).toHaveTextContent("2 source emails");
  expect(screen.queryByText("Saved draft summary.")).not.toBeInTheDocument();
  expect(flow.edges.filter(edge => edge.target === "summary:a").map(edge => edge.source)).toEqual(["a", "b"]);
  expect(flow.edges.filter(edge => edge.target === "summary:c").map(edge => edge.source)).toEqual(["c"]);
  expect(flow.edges.find(edge => edge.id === "reply:b")).toMatchObject({ source: "a", target: "b" });
  expect(document.querySelector(".email-graph-story")).toBeNull();
});
it("clears a summary highlight when the reader selects a different email", () => {
  const view = render(fixture());
  fireEvent.click(within(screen.getByTestId("summary:a")).getByRole("button"));
  expect(screen.getByTestId("b")).toHaveClass("email-graph-related");
  view.rerender(fixture("c"));
  expect(document.querySelectorAll(".email-graph-related")).toHaveLength(0);
  expect(within(screen.getByTestId("summary:a")).getByRole("button")).toHaveAttribute("aria-pressed", "false");
});
it("highlights and frames all corresponding emails without opening the reader, and replaces the selection", () => {
  const onSelect = vi.fn();
  render(fixture("a", onSelect));
  fireEvent.click(within(screen.getByTestId("summary:a")).getByRole("button"));
  expect(screen.getByTestId("a")).toHaveClass("email-graph-related");
  expect(screen.getByTestId("b")).toHaveClass("email-graph-related");
  expect(screen.getByTestId("c")).not.toHaveClass("email-graph-related");
  expect(flow.fitView).toHaveBeenLastCalledWith(expect.objectContaining({ nodes: [{ id: "a" }, { id: "b" }, { id: "summary:a" }], duration: 0 }));
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByTestId("summary:c")).getByRole("button"));
  expect(screen.getByTestId("a")).not.toHaveClass("email-graph-related");
  expect(screen.getByTestId("b")).not.toHaveClass("email-graph-related");
  expect(screen.getByTestId("c")).toHaveClass("email-graph-related");
});
it("keeps email reading independent and includes callouts in Fit all with distinct toolbar icons", () => {
  const onSelect = vi.fn();
  render(fixture("a", onSelect));
  fireEvent.click(within(screen.getByTestId("a")).getByRole("button"));
  expect(onSelect).toHaveBeenCalledWith("a");
  fireEvent.click(screen.getByRole("button", { name: "Fit all" }));
  expect(flow.fitView.mock.lastCall?.[0].nodes.map((node: Node) => node.id)).toContain("summary:a");
  expect(screen.getByRole("button", { name: "Fit all" }).querySelector("svg")).toHaveClass("lucide-scan");
  expect(screen.getByRole("button", { name: "Open full screen" }).querySelector("svg")).toHaveClass("lucide-expand");
});

it("keeps routine mail and its reply edges while linking a callout only to the consequential update", () => {
  const routine = { ...mail("a", 13), omitGraphSummary: true as const };
  const announcement = { ...mail("b", 14, "a"), summary: "Submission deadline moved to Friday." };
  const onSelect = vi.fn();
  render(fixture("a", onSelect, [routine, announcement]));
  expect(screen.queryByTestId("summary:a")).not.toBeInTheDocument();
  expect(screen.getByTestId("summary:b")).toHaveTextContent("Submission deadline moved to Friday.");
  expect(screen.getByTestId("summary:b")).toHaveTextContent("1 source email");
  expect(flow.edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "reply:b", source: "a", target: "b" }),
    expect.objectContaining({ id: "summary-link:summary:b:b", source: "b", target: "summary:b" }),
  ]));
  expect(flow.edges).toHaveLength(2);
  fireEvent.click(within(screen.getByTestId("a")).getByRole("button"));
  expect(onSelect).toHaveBeenCalledWith("a");
});

it("frames the email by itself when there is no story to show", () => {
  const routine = { ...mail("a", 13), omitGraphSummary: true as const };
  const empty = { ...mail("b", 14, "a"), summary: undefined, bodyText: "" };
  render(fixture("a", vi.fn(), [routine, empty]));
  expect(screen.getByTestId("a")).toBeInTheDocument();
  expect(screen.getByTestId("b")).toBeInTheDocument();
  expect(flow.nodes.filter(node => node.type === "summary")).toEqual([]);
  expect(screen.queryByText(/Dashed links connect/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Opened email" }));
  expect(flow.fitView.mock.lastCall?.[0].nodes).toEqual([{ id: "a" }]);
});

it("bridges related topic threads in the unified graph and shares story summaries", () => {
  const primary = mail("ra", 13);
  const related = {
    ...mail("contract", 16),
    subject: "契約条件の変更について",
    relatedTopic: true,
    threadKey: "gmail:contract",
    summary: "Updates RA contract terms.",
  };
  render(fixture("ra", vi.fn(), [primary, related]));
  expect(flow.edges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "topic:ra:contract",
        source: "ra",
        target: "contract",
        label: "Related thread",
      }),
    ]),
  );
  const summary = screen.getByTestId("summary:ra");
  expect(summary).toHaveTextContent("Saved ra summary.");
  expect(summary).toHaveTextContent("Updates RA contract terms.");
});
