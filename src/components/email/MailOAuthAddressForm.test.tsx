import { afterEach, expect, it, vi } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { MailOAuthAddressForm } from "./MailOAuthAddressForm";
afterEach(() => { vi.unstubAllGlobals(); });
it.each(["en", "zh-CN", "ja"] as const)("finishes the existing sign-in with one address submission in %s", async locale => {
  const zh = locale === "zh-CN", connected = vi.fn();
  const fetch = vi.fn().mockResolvedValue(Response.json({ connected: true })); vi.stubGlobal("fetch", fetch);
  renderWithIntl(<MailOAuthAddressForm onConnected={connected} onCancelled={() => {}} />, { locale });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(locale === "ja" ? "Outlookメールアドレス" : zh ? "Outlook 邮箱地址" : "Outlook email address"), "mailbox@outlook.com");
  await user.click(screen.getByRole("button", { name: locale === "ja" ? "メールボックスを接続" : zh ? "连接邮箱" : "Connect mailbox" }));
  await waitFor(() => expect(connected).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/email/accounts/oauth/address", expect.objectContaining({ method: "POST", body: JSON.stringify({ email: "mailbox@outlook.com" }) }));
  expect(screen.queryByRole("link", { name: /Microsoft/ })).not.toBeInTheDocument();
});
it("keeps mismatched-address recovery retryable without showing provider details", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ code: "verification_failed", error: "PRIVATE-PROVIDER" }, { status: 400 })); vi.stubGlobal("fetch", fetch);
  renderWithIntl(<MailOAuthAddressForm onConnected={() => {}} onCancelled={() => {}} />);
  fireEvent.change(screen.getByLabelText("Outlook email address"), { target: { value: "other@outlook.com" } });
  fireEvent.submit(screen.getByRole("button", { name: "Connect mailbox" }).closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent("could not match");
  expect(screen.getByRole("alert")).not.toHaveTextContent("PRIVATE");
  expect(screen.getByRole("button", { name: "Connect mailbox" })).toBeEnabled();
});
it("cancels without requiring an email or creating an account", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ cancelled: true })); vi.stubGlobal("fetch", fetch);
  const cancelled = vi.fn(); renderWithIntl(<MailOAuthAddressForm onConnected={() => {}} onCancelled={cancelled} />);
  await userEvent.setup().click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancelled).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/email/accounts/oauth/address", { method: "DELETE" });
});
it("locks simultaneous submissions while verification is pending", async () => {
  const fetch = vi.fn().mockReturnValue(new Promise(() => {})); vi.stubGlobal("fetch", fetch);
  renderWithIntl(<MailOAuthAddressForm onConnected={() => {}} onCancelled={() => {}} />);
  const form = screen.getByRole("button", { name: "Connect mailbox" }).closest("form")!;
  fireEvent.submit(form); fireEvent.submit(form);
  expect(fetch).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Checking mailbox…" })).toBeDisabled();
});