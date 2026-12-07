import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import { AiUsageSettings } from "./AiUsageSettings";
import type { UsageSummary } from "@/lib/ai-usage";

const totals = (patch = {}) => ({ calls: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedCalls: 0, ...patch });
const summary: UsageSummary = {
  days: 30, since: "2026-11-07T00:00:00.000Z", truncated: false,
  totals: totals({ calls: 3, failedCalls: 1, inputTokens: 1_200_000, outputTokens: 30_000, costUsd: 1.234, unpricedCalls: 1 }),
  models: [{ ...totals({ calls: 2, inputTokens: 1_200_000, outputTokens: 30_000, costUsd: 1.234 }), model: "GPT X", provider: "Test AI" }],
  daily: [{ date: "2026-12-06", tokens: 1_230_000, costUsd: 1.234, calls: 3 }],
  tasks: [
    { ...totals({ calls: 2, failedCalls: 1, inputTokens: 1_200_000, outputTokens: 30_000, costUsd: 1.234 }), id: "email_draft:1", kind: "email_draft", workflow: "chat", startedAt: "2026-12-06T09:00:00.000Z", endedAt: "2026-12-06T09:01:00.000Z", models: ["GPT X"] },
    { ...totals({ calls: 1, unpricedCalls: 1, inputTokens: 10 }), id: "x:1", kind: "something_new", workflow: "chat", startedAt: "2026-12-05T09:00:00.000Z", endedAt: "2026-12-05T09:00:00.000Z", models: ["Mystery"] },
  ],
};

function render(summaryFor: (days: number) => UsageSummary | null) {
  const usageSummary = vi.fn(async (days: number) => {
    const value = summaryFor(days);
    return value ? new Response(JSON.stringify({ usage: value })) : new Response(JSON.stringify({ error: "no" }), { status: 500 });
  });
  const transport = createMemoryTransport({ delegate: { app: { usage: { summary: usageSummary } } } } as never);
  renderWithIntl(<ProductTransportProvider transport={transport}><AiUsageSettings /></ProductTransportProvider>);
  return usageSummary;
}

describe("AiUsageSettings", () => {
  it("shows totals, models and tasks with estimated costs", async () => {
    render(() => summary);
    expect(await screen.findByText("$1.23*")).toBeInTheDocument();
    expect(screen.getByText("Drafting a reply")).toBeInTheDocument();
    expect(screen.getByText("Other AI work")).toBeInTheDocument();
    expect(screen.getAllByText("No price").length).toBeGreaterThan(0);
    expect(screen.getByText(/Some calls used a model with no listed price/)).toBeInTheDocument();
    expect(screen.getByRole("listitem", { name: /1.2M tokens/ })).toBeInTheDocument();
  });

  it("reloads for another period", async () => {
    const usageSummary = render(() => summary);
    await screen.findByText("$1.23*");
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    await waitFor(() => expect(usageSummary).toHaveBeenCalledWith(7, expect.anything()));
    expect(screen.getByRole("button", { name: "Last 7 days" })).toHaveAttribute("aria-pressed", "true");
  });

  it("says when there is nothing yet", async () => {
    render(() => ({ ...summary, totals: totals(), models: [], daily: [], tasks: [] }));
    expect(await screen.findByText(/No AI work in this period yet/)).toBeInTheDocument();
  });

  it("says when usage can't be loaded", async () => {
    render(() => null);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load AI usage");
  });
});
