import React from "react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { OpportunityScoutLauncher } from "./OpportunityScoutSheet";

vi.mock("@/components/manager-workspace/ManagerWorkspaceProvider", () => ({
  useManagerWorkspace: () => ({ updateWorkspaceState: vi.fn() })
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() })
}));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

describe("OpportunityScoutLauncher", () => {
  beforeEach(() => fetchMock.mockReset());

  it("remains visible but disabled while shared research is preparing", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ready: false, status: "preparing" }) });
    renderWithIntl(<OpportunityScoutLauncher />, { locale: "en" });

    expect(screen.getByRole("button", { name: "Find new opportunities" })).toBeDisabled();
    expect(await screen.findByText("Opportunity scout is preparing. Check back in a moment.")).toBeInTheDocument();
  });

  it("enables every authenticated workspace launcher when shared research is ready", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ready: true, status: "ready" }) });
    renderWithIntl(<OpportunityScoutLauncher />, { locale: "en" });

    await waitFor(() => expect(screen.getByRole("button", { name: "Find new opportunities" })).toBeEnabled());
  });

  it("opens with a compact trust line and unnumbered progressive headings", async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ready: true, status: "ready" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ briefs: [] }) });
    renderWithIntl(<OpportunityScoutLauncher />, { locale: "en" });

    const launcher = screen.getByRole("button", { name: "Find new opportunities" });
    await waitFor(() => expect(launcher).toBeEnabled());
    await user.click(launcher);

    expect(await screen.findByText("Albarque only contacts people who have publicly invited collaboration and respects opt-outs.")).toBeInTheDocument();
    expect(screen.getByText("Describe the deal")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Structure brief" })).toBeInTheDocument();
    expect(screen.queryByText(/No inferred email, rates, budgets/)).not.toBeInTheDocument();
    expect(screen.queryByText("1")).not.toBeInTheDocument();
  });

  it("keeps later review and prospect headings progressive without step numbers", async () => {
    const user = userEvent.setup();
    const brief = {
      id: "brief-1",
      version: 1,
      createdAt: "2026-07-14T00:00:00.000Z",
      updatedAt: "2026-07-14T00:00:00.000Z",
      title: "Japan beauty collaborations",
      rawRequest: "Japan-based sustainable beauty brands",
      location: "Japan",
      collaborationTypes: ["sponsorship"],
      topics: ["sustainable beauty"],
      channels: ["Instagram"],
      audienceFit: "Beauty audience",
      deliverables: ["Reel"],
      compensationTypes: ["paid"],
      minimumRate: 80000,
      rateCurrency: "JPY",
      startsAt: null,
      endsAt: null,
      exclusions: [],
      preferences: [],
      structuringStatus: "structured"
    };
    const run = {
      id: "run-1",
      briefId: brief.id,
      status: "completed",
      deadlineAt: "2026-07-14T00:12:00.000Z",
      targetCount: 10,
      searchesUsed: 1,
      fetchesUsed: 1,
      rawProspectsSeen: 1,
      qualifiedCount: 0,
      outreachReadyCount: 0,
      shortfallReason: null,
      candidates: []
    };
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ready: true, status: "ready" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ briefs: [brief] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ brief }) })
      .mockResolvedValueOnce({ ok: true, status: 202, json: async () => ({ run }) });
    renderWithIntl(<OpportunityScoutLauncher />, { locale: "en" });

    const launcher = screen.getByRole("button", { name: "Find new opportunities" });
    await waitFor(() => expect(launcher).toBeEnabled());
    await user.click(launcher);

    expect(await screen.findByText("Outreach brief")).toBeInTheDocument();
    expect(screen.getByText("Tweak any field. Comma-separate multi-value fields.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start research" }));
    expect(await screen.findByText("Prospects")).toBeInTheDocument();
    expect(screen.queryByText("2")).not.toBeInTheDocument();
    expect(screen.queryByText("3")).not.toBeInTheDocument();
  });
});
