import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AuthSessionContext } from "@/components/auth/auth-session-context";
import { ToastProvider } from "@/components/primitives/Toast";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { PasswordChangeForm, validatePasswordChange } from "./PasswordChangeForm";

function renderForm(changePassword = vi.fn().mockResolvedValue(undefined)) {
  return {
    changePassword,
    ...renderWithIntl(
      <ToastProvider>
        <AuthSessionContext.Provider value={{ changePassword }}>
          <PasswordChangeForm />
        </AuthSessionContext.Provider>
      </ToastProvider>
    )
  };
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Current password"), "current-password");
  await user.type(screen.getByLabelText("New password"), "new-password");
  await user.type(screen.getByLabelText("Confirm new password"), "new-password");
}

describe("PasswordChangeForm", () => {
  it("validates length, reuse, and confirmation before calling Supabase", async () => {
    const user = userEvent.setup();
    const { changePassword } = renderForm();
    const action = screen.getByRole("button", { name: "Update password" });

    expect(action).toBeDisabled();
    await user.type(screen.getByLabelText("Current password"), "current-password");
    await user.type(screen.getByLabelText("New password"), "short");
    await user.type(screen.getByLabelText("Confirm new password"), "short");
    await user.click(action);
    expect(await screen.findByRole("alert")).toHaveTextContent("New password must be at least 8 characters.");

    await user.clear(screen.getByLabelText("New password"));
    await user.type(screen.getByLabelText("New password"), "current-password");
    await user.clear(screen.getByLabelText("Confirm new password"));
    await user.type(screen.getByLabelText("Confirm new password"), "current-password");
    await user.click(action);
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a new password different from your current password.");

    await user.clear(screen.getByLabelText("New password"));
    await user.type(screen.getByLabelText("New password"), "new-password");
    await user.clear(screen.getByLabelText("Confirm new password"));
    await user.type(screen.getByLabelText("Confirm new password"), "different-password");
    await user.click(action);
    expect(await screen.findByRole("alert")).toHaveTextContent("New passwords do not match.");
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("preserves password whitespace and clears all fields after success", async () => {
    const user = userEvent.setup();
    const { changePassword } = renderForm();
    const current = "  current password  ";
    const next = "  new password  ";

    await user.type(screen.getByLabelText("Current password"), current);
    await user.type(screen.getByLabelText("New password"), next);
    await user.type(screen.getByLabelText("Confirm new password"), next);
    await user.click(screen.getByRole("button", { name: "Update password" }));

    await waitFor(() => expect(changePassword).toHaveBeenCalledWith({ currentPassword: current, newPassword: next }));
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    expect(screen.getByLabelText("New password")).toHaveValue("");
    expect(screen.getByLabelText("Confirm new password")).toHaveValue("");
    expect(await screen.findByRole("status")).toHaveTextContent("Password updated.");
  });

  it("keeps entered values and localizes a rejected current password", async () => {
    const user = userEvent.setup();
    const changePassword = vi.fn().mockRejectedValue(Object.assign(new Error("Invalid"), { code: "current_password_invalid", status: 400 }));
    renderForm(changePassword);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Update password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Current password is incorrect. Try again.");
    expect(screen.getByLabelText("Current password")).toHaveValue("current-password");
    expect(screen.getByLabelText("New password")).toHaveValue("new-password");
    expect(screen.getByLabelText("Confirm new password")).toHaveValue("new-password");
  });

  it("uses safe fallback copy for unknown Auth failures", async () => {
    const user = userEvent.setup();
    const changePassword = vi.fn().mockRejectedValue(new Error("Private provider detail"));
    renderForm(changePassword);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Update password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not update password. Check your connection and try again.");
    expect(screen.queryByText("Private provider detail")).not.toBeInTheDocument();
  });

  it("locks duplicate submission while an update is in flight", async () => {
    const user = userEvent.setup();
    let resolveChange: (() => void) | undefined;
    const changePassword = vi.fn().mockImplementation(() => new Promise<void>((resolve) => { resolveChange = resolve; }));
    renderForm(changePassword);

    await fillValidForm(user);
    const form = screen.getByRole("button", { name: "Update password" }).closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);
    expect(changePassword).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Updating…" })).toBeDisabled();
    expect(screen.getByLabelText("Current password")).toBeDisabled();

    await act(async () => resolveChange?.());
    expect(await screen.findByRole("status")).toHaveTextContent("Password updated.");
  });

  it("provides independent visibility controls and password-manager hints", async () => {
    const user = userEvent.setup();
    renderForm();
    const current = screen.getByLabelText("Current password");
    const next = screen.getByLabelText("New password");
    const confirmation = screen.getByLabelText("Confirm new password");

    expect(current).toHaveAttribute("autocomplete", "current-password");
    expect(next).toHaveAttribute("autocomplete", "new-password");
    expect(confirmation).toHaveAttribute("autocomplete", "new-password");
    await user.type(current, "current-password");
    await user.click(screen.getByRole("button", { name: "Show current password" }));
    expect(current).toHaveAttribute("type", "text");
    expect(next).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Hide current password" }));
    expect(current).toHaveAttribute("type", "password");
    expect(current).toHaveValue("current-password");
  });
});

describe("validatePasswordChange", () => {
  const valid = { currentPassword: "old-password", newPassword: "new-password", confirmation: "new-password" };

  it.each([
    [{ currentPassword: "" }, "currentRequired"],
    [{ newPassword: "" }, "newRequired"],
    [{ newPassword: "short", confirmation: "short" }, "tooShort"],
    [{ newPassword: "old-password", confirmation: "old-password" }, "same"],
    [{ confirmation: "" }, "confirmRequired"],
    [{ confirmation: "different-1" }, "mismatch"]
  ])("rejects %j with %s", (override, expected) => {
    expect(validatePasswordChange({ ...valid, ...override })).toBe(expected);
  });

  it("accepts valid input", () => {
    expect(validatePasswordChange(valid)).toBeNull();
  });
});
