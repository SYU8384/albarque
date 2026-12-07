import { fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UnifiedFromPicker } from "./UnifiedFromPicker";
import type { MailAccount } from "@/lib/email-accounts";
const locale = vi.hoisted(() => ({ value: "en" }));
vi.mock("next-intl", () => ({ useLocale: () => locale.value }));
const account: MailAccount = { id: "gmail", provider: "gmail", transport: "gmail_api", email: "owner@gmail.com", status: "connected", sync_actions: false, import_since: "", last_sync_at: null, retry_at: null, last_error: null, generation: 1 };
const groups = [{ accountId: "gmail", accountEmail: account.email, senders: [{ email: account.email, displayName: "Owner", isPrimary: true, isDefault: false, verified: true }, { email: "alias@example.org", displayName: "Owner", isPrimary: false, isDefault: true, verified: true }, { email: "pending@example.org", displayName: "", verified: false }] }];
beforeEach(() => vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ groups }) })));
afterEach(() => { vi.unstubAllGlobals(); locale.value = "en"; });
it.each([
  ["en", "Mailbox", "Independent SMTP", "Manage Gmail aliases"],
  ["zh-CN", "邮箱", "独立 SMTP", "管理 Gmail 别名"],
  ["ja", "メールボックス", "独立SMTP", "Gmailエイリアスを管理"],
])("labels associated identities by receiving mailbox in %s", async (language, mailbox, smtp, manageAliases) => {
  locale.value = language;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ groups: [
    ...groups,
    { accountId: "", accountEmail: "", senders: [{email:"support@example.net", displayName:"Support", verified:true, smtpIdentityId:"support"}] },
  ] }) }));
  const accounts: MailAccount[] = [account, {...account, id:"outlook", email:"work@example.net", provider:"outlook", transport:"graph"}];
  const view = render(<UnifiedFromPicker accounts={accounts} accountId="gmail" fromEmail="" ownerId="owner" onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText(mailbox + " · " + account.email)).toBeVisible();
  expect(screen.getByText(mailbox + " · work@example.net")).toBeVisible();
  expect(await screen.findByText(smtp, {selector:"p"})).toBeVisible();
  expect(screen.getByRole("link", {name:manageAliases})).toHaveAttribute("href",expect.stringContaining("authuser=owner%40gmail.com"));
  view.rerender(<UnifiedFromPicker accounts={accounts} accountId="outlook" fromEmail="" ownerId="owner" onChange={vi.fn()} />);
  expect(screen.queryByRole("link", {name:manageAliases})).not.toBeInTheDocument();
});
it("selects a verified alias without changing its account and restores trigger focus", async () => {
 const change = vi.fn(); render(<UnifiedFromPicker accounts={[account]} accountId="gmail" fromEmail="" ownerId="owner" onChange={change} />);
 fireEvent.click(screen.getByRole("button", { name: /^From / }));
 fireEvent.click(await screen.findByRole("button", { name: /alias@example.org/ }));
 expect(change).toHaveBeenCalledWith("gmail", "alias@example.org"); expect(screen.queryByRole("dialog")).not.toBeInTheDocument(); expect(screen.getByRole("button", { name: /^From / })).toHaveFocus();
});
it("returns the SMTP identity ID and distinguishes a saved native sender at the same address", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ groups: [{
    ...groups[0], senders: [{ ...groups[0].senders[1], smtpIdentityId: "smtp-id" }],
  }] }) }));
  const change = vi.fn();
  const view = render(<UnifiedFromPicker accounts={[account]} accountId="gmail" fromEmail="alias@example.org" nativeTransportLocked ownerId="owner" onChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: /^From / }));
  const option = await screen.findByRole("button", {name: /alias@example.org.*Independent SMTP/});
  expect(option).toBeDisabled();
  expect(option).toHaveAttribute("aria-pressed", "false");
  view.rerender(<UnifiedFromPicker accounts={[account]} accountId="gmail" fromEmail="" ownerId="owner" onChange={change} />);
  fireEvent.click(option);
  expect(change).toHaveBeenCalledWith("gmail", "alias@example.org", "smtp-id");
});
it("can select a standalone identity without a connected mailbox and labels unavailable SMTP choices", async () => {
  const standalone = { accountId: "", accountEmail: "", senders: [
    {email:"enabled@example.org",displayName:"Sender",verified:true,smtpIdentityId:"outgoing"},
    {email:"disabled@example.org",displayName:"Other",verified:false,smtpIdentityId:"disabled"},
  ] };
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:true,json:async () => ({groups:[standalone]})}));
  const change = vi.fn();
  render(<UnifiedFromPicker accounts={[]} accountId="" fromEmail="" ownerId="owner" onChange={change} />);
  fireEvent.click(screen.getByRole("button",{name:/^From /}));
  expect(await screen.findByRole("button",{name:/disabled@example.org.*Verify SMTP sender/})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:/enabled@example.org.*Independent SMTP/}));
  expect(change).toHaveBeenCalledWith("","enabled@example.org","outgoing");
});
it("shows unavailable aliases and prevents choosing pending or other-account senders", async () => {
 render(<UnifiedFromPicker accounts={[account, { ...account, id: "other", email: "other@gmail.com" }]} accountId="gmail" fromEmail="removed@example.org" lockedAccountId="gmail" ownerId="owner" onChange={vi.fn()} />);
 fireEvent.click(screen.getByRole("button", { name: /^From / }));
 expect(await screen.findByRole("button", { name: /pending@example.org/ })).toBeDisabled(); expect(screen.getByRole("button", { name: /other@gmail.com Account/ })).toBeDisabled(); expect(screen.getByText(/removed@example.org — Unavailable/)).toBeInTheDocument();
 fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("refreshes the list without resetting the selected From address", async () => {
 render(<UnifiedFromPicker accounts={[account]} accountId="gmail" fromEmail="alias@example.org" ownerId="owner" onChange={vi.fn()} />);
 fireEvent.click(screen.getByRole("button", { name: /^From / })); await screen.findByRole("button", { name: /pending@example.org/ });
 fireEvent.click(screen.getByRole("button", { name: "Refresh senders" })); await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2)); expect(screen.getByRole("button", { name: /^From alias@example.org/ })).toBeInTheDocument();
 expect(screen.getByRole("link", { name: "Manage Gmail aliases" })).toHaveAttribute("href", expect.stringContaining("authuser=owner%40gmail.com"));
});
it("does not show the previous owner's alias list when an aborted request completes", async () => {
 let resolveOld!: (value: Response) => void;
 vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; })).mockResolvedValueOnce({ ok: true, json: async () => ({ groups: [] }) } as Response);
 const view=render(<UnifiedFromPicker accounts={[account]} accountId="gmail" fromEmail="" ownerId="old" onChange={vi.fn()} />);
 view.rerender(<UnifiedFromPicker accounts={[]} accountId="" fromEmail="" ownerId="new" onChange={vi.fn()} />);
 await act(async () => { resolveOld({ ok: true, json: async () => ({ groups }) } as Response); });
 fireEvent.click(screen.getByRole("button", { name: /^From / })); expect(screen.queryByText("alias@example.org")).not.toBeInTheDocument();
});
