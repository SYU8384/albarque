import React from "react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/primitives/Toast";
import { AuthSessionContext } from "@/components/auth/auth-session-context";
import { renderWithIntl } from "../../../../../../tests/utils/renderWithIntl";
import AccountSettingsPage from "./page";

const manager = vi.hoisted(() => ({ signOut: vi.fn() }));
const authSession = vi.hoisted(() => ({ changePassword: vi.fn() }));

vi.mock("@/components/manager-workspace/ManagerWorkspaceProvider", () => ({
  useManagerWorkspace: () => ({ authEmail: "owner@example.com", signOut: manager.signOut })
}));

function renderPage() {
  return renderWithIntl(
    <ToastProvider>
      <AuthSessionContext.Provider value={authSession}>
        <AccountSettingsPage />
      </AuthSessionContext.Provider>
    </ToastProvider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  authSession.changePassword.mockReset().mockResolvedValue(undefined);
});

describe("AccountSettingsPage", () => {
  it("hydrates and persists the display name while keeping the sign-in email read-only", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ displayName: "Wen" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ displayName: "Wen Lin" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    renderPage();

    const name = await screen.findByLabelText("Display name");
    expect(name).toHaveValue("Wen");
    expect(screen.getByLabelText("Email")).toHaveAttribute("readonly");
    expect(screen.getByRole("link", { name: "View Privacy Policy" })).toHaveAttribute("href", "https://www.albarque.com/privacy");
    expect(screen.getByRole("link", { name: "Contact support" })).toHaveAttribute("href", "mailto:support@albarque.com");

    await user.clear(name);
    await user.type(name, "Wen Lin");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith("/api/account/profile", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ displayName: "Wen Lin" })
    })));
    expect(await screen.findByRole("status")).toHaveTextContent("Account settings saved.");
  });

  it("keeps typed input and explains a failed save", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ displayName: "Wen" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Write failed" }), { status: 500 })));

    renderPage();
    const name = await screen.findByLabelText("Display name");
    await user.clear(name);
    await user.type(name, "Wen Lin");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Write failed");
    expect(name).toHaveValue("Wen Lin");
  });

  it("places password change after account details and uses the active auth session", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ displayName: "Wen" }), { status: 200 })));

    renderPage();
    expect(await screen.findByLabelText("Display name")).toHaveValue("Wen");
    const accountCard = screen.getByLabelText("Email").closest(".om-card");
    const passwordCard = screen.getByRole("region", { name: "Password" });
    expect(accountCard?.nextElementSibling?.firstElementChild).toBe(passwordCard);

    await user.type(screen.getByLabelText("Current password"), "current-password");
    await user.type(screen.getByLabelText("New password"), "new-password");
    await user.type(screen.getByLabelText("Confirm new password"), "new-password");
    await user.click(screen.getByRole("button", { name: "Update password" }));

    await waitFor(() => expect(authSession.changePassword).toHaveBeenCalledWith({
      currentPassword: "current-password",
      newPassword: "new-password"
    }));
    expect(await screen.findByRole("status")).toHaveTextContent("Password updated.");
  });

  it("shows no sign-out, password or invitation controls in a local install", async () => {
    vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1");
    try {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ displayName: "Wen" }), { status: 200 })));
      renderPage();
      expect(await screen.findByLabelText("Display name")).toHaveValue("Wen");
      expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Update password" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Request access" })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
