import React from "react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AuthSessionContext } from "@/components/auth/auth-session-context";
import { ToastProvider } from "@/components/primitives/Toast";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { SecurityMfaCard } from "./SecurityMfaCard";

describe("SecurityMfaCard", () => {
  it("enrolls and verifies a TOTP factor and revokes other sessions", async () => {
    const user = userEvent.setup();
    const listFactors = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "factor-1", friendlyName: "Albarque", status: "verified" }]);
    const enrollTotp = vi.fn().mockResolvedValue({
      factorId: "factor-1",
      qrCode: "data:image/svg+xml;utf-8,<svg></svg>",
      secret: "JBSWY3DPEHPK3PXP",
      uri: "otpauth://totp/Albarque?secret=JBSWY3DPEHPK3PXP",
    });
    const verifyTotp = vi.fn().mockResolvedValue(undefined);
    const unenrollFactor = vi.fn().mockResolvedValue(undefined);
    const signOutOtherSessions = vi.fn().mockResolvedValue(undefined);

    renderWithIntl(
      <ToastProvider>
        <AuthSessionContext.Provider
          value={{
            changePassword: vi.fn(),
            signOutOtherSessions,
            mfa: { listFactors, enrollTotp, verifyTotp, unenrollFactor },
          }}
        >
          <SecurityMfaCard />
        </AuthSessionContext.Provider>
      </ToastProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Enable 2FA" }));
    expect(enrollTotp).toHaveBeenCalledWith("Albarque");
    expect(await screen.findByText("JBSWY3DPEHPK3PXP")).toBeInTheDocument();

    await user.type(screen.getByLabelText("6-digit verification code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify & enable" }));
    await waitFor(() => expect(verifyTotp).toHaveBeenCalledWith({ factorId: "factor-1", code: "123456" }));
    expect(await screen.findByRole("button", { name: "Disable 2FA" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign out all other devices" }));
    expect(signOutOtherSessions).toHaveBeenCalledTimes(1);
  });
});
