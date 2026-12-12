import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { diaryExtension } from "@/lib/extensions/bundled/diary";
import { expensesExtension } from "@/lib/extensions/bundled/expenses";
import { nutritionExtension } from "@/lib/extensions/bundled/nutrition";
import { ExtensionsPage } from "./ExtensionsPage";

const { install, go } = vi.hoisted(() => ({ install: vi.fn(), go: vi.fn() }));
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
vi.mock("@/components/manager-workspace/page-header", () => ({ WorkspacePageHeader: () => null }));
vi.mock("./extensions-client", () => ({
  useInstalledExtensions: () => [
    { manifest: nutritionExtension },
    { manifest: expensesExtension, install: {}, state: "needs_consent" },
    { manifest: diaryExtension },
  ],
  useGo: () => go,
  extensionsApi: { install },
  announceExtensionsChanged: vi.fn(),
}));

function open(name: string) {
  install.mockClear();
  render(<ExtensionsPage />);
  fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
  return within(screen.getByRole("dialog"));
}

describe("Extension consent", () => {
  it("shows photo processing without claiming email access and keeps details optional", () => {
    const dialog = open(nutritionExtension.name.en);
    expect(dialog.getByText(/Receives entries and shared photos/)).toBeVisible();
    expect(dialog.queryByText(/matched emails/i)).toBeNull();
    const details = dialog.getByText("Privacy and permission details");
    expect(dialog.getByText(/It needs a model/)).not.toBeVisible();
    fireEvent.click(details);
    expect(dialog.getByText(/It needs a model/)).toBeVisible();
    fireEvent.click(dialog.getByText("Cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(install).not.toHaveBeenCalled();
  });

  it("discloses email processing and optional lookup before agreeing to an update", () => {
    const dialog = open(expensesExtension.name.en);
    expect(dialog.getByText(/Checks recent senders/)).toBeVisible();
    expect(dialog.getByText(/and matched emails/)).toBeVisible();
    expect(dialog.getByText(/Optional online lookup/)).toBeVisible();
    fireEvent.click(dialog.getByRole("checkbox"));
    fireEvent.click(dialog.getByText("Agree and update"));
    expect(install).toHaveBeenCalledWith(expensesExtension.id, false);
  });

  it("keeps Diary’s opt-in and photo exclusions visible", () => {
    const dialog = open(diaryExtension.name.en);
    expect(dialog.getByText(/photos are not sent/)).toBeVisible();
    expect(dialog.getByText(/Only if you turn on Alba/)).toBeVisible();
  });
});
