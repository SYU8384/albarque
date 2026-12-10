import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../../../../tests/utils/renderWithIntl";

const mocks = vi.hoisted(() => ({ available: false }));
vi.mock("@/components/manager-workspace/AiFeatureNotice", () => ({
  useAiCapabilities: () => ({ permitted: true, runtimeAvailable: mocks.available, available: mocks.available, reason: mocks.available ? "available" : "runtime_unavailable" }),
}));

import AiFeaturesSettingsPage from "./page";

describe("With and without AI settings page", () => {
  beforeEach(() => { mocks.available = false; });

  it("compares each feature without and with AI, and offers to connect a provider", () => {
    renderWithIntl(<AiFeaturesSettingsPage />, { locale: "en" });
    expect(screen.getByRole("columnheader", { name: "Without AI" })).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "Categories" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("AI is not connected.");
    expect(screen.getByRole("link", { name: "Connect an AI provider" })).toHaveAttribute("href", "/settings/runtime");
  });

  it("says when AI is connected", () => {
    mocks.available = true;
    renderWithIntl(<AiFeaturesSettingsPage />, { locale: "ja" });
    expect(screen.getByRole("status")).toHaveTextContent("AIは接続されています。");
    expect(screen.getAllByRole("row")).toHaveLength(12);
    expect(screen.getByRole("rowheader", { name: "メールの関係図" })).toBeInTheDocument();
  });
});
