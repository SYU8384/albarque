import React from "react";
import type { Workspace } from "@/lib/types";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../../../../tests/utils/renderWithIntl";
import ManagerSettingsPage from "./page";

const mocks = vi.hoisted(() => ({
  showIntroduction: vi.fn(),
  patchWorkspaceSettings: vi.fn(),
  startupDestination: undefined as Workspace["startupDestination"],
  updateAgentPersonalization: vi.fn()
}));

vi.mock("@/components/manager-workspace/ManagerWorkspaceProvider", () => ({
  useManagerWorkspace: () => ({
    bootstrapAnswers: {
      agentName: "Mina",
      agentNameCustom: "",
      voicePreset: "calm_operator",
      voiceInstructions: "",
      tone: "",
      workflowStyle: "",
      folderPreference: ""
    },
    workspace: { startupDestination: mocks.startupDestination },
    patchWorkspaceSettings: mocks.patchWorkspaceSettings,
    showIntroduction: mocks.showIntroduction,
    updateAgentPersonalization: mocks.updateAgentPersonalization
  })
}));

describe("ManagerSettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.startupDestination = undefined;
  });

  it.each([["last_visited", "manager"], ["briefing", "briefing"]] as const)(
    "shows the effective start page for a saved %s setting",
    async (saved, displayed) => {
      mocks.startupDestination = saved;
      renderWithIntl(<ManagerSettingsPage />);
      const startPage = screen.getByRole("combobox", { name: "Open to" });
      expect(startPage).toHaveValue(displayed);
      expect(screen.queryByRole("option", { name: "Last visited" })).not.toBeInTheDocument();
      await userEvent.selectOptions(startPage, "inbox");
      expect(mocks.patchWorkspaceSettings).toHaveBeenCalledWith({ startupDestination: "inbox" });
      expect(screen.getByRole("status")).toHaveTextContent("Start page saved.");
    }
  );

  it("keeps the interactive tour and personalization in Chinese", async () => {
    renderWithIntl(<ManagerSettingsPage />, { locale: "zh-CN" });

    expect(screen.getByRole("heading", { name: "Alba" })).toBeInTheDocument();
    expect(screen.getByText("设置 Alba 的语气和长期指令。")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "个性化 Alba" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^沉稳/ })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: /^亲切/ }));
    expect(mocks.updateAgentPersonalization.mock.calls).toEqual([["voicePreset", "warm_friend"]]);
    expect(screen.queryByText("设置与恢复")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重新体验互动导览" }));
    expect(mocks.showIntroduction).toHaveBeenCalledTimes(1);
  });
});
