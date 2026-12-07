import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { MailAccountsPanel } from "./MailAccountsPanel";
import { MailAccountConnectForm } from "./MailAccountConnectForm";
const accountState = { accounts: [], primaryAccountId: null, loaded: true, savePrimaryAccount: async () => {}, providers: { outlook: { available: true } }, enabled: true, additional: true, error: false, refresh: async () => {} };
afterEach(() => vi.unstubAllGlobals());
it("shows the address step only for a server-confirmed pending sign-in", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: true })));
  renderWithIntl(<MailAccountsPanel initiallyAdding initialProvider="outlook" accountState={accountState} />);
  expect(await screen.findByRole("heading", { name: "Finish connecting Outlook" })).toBeInTheDocument();
  expect(screen.getByLabelText("Outlook email address")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Continue with Microsoft" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add account" })).toBeDisabled();
});
it("offers only Continue with Microsoft before sign-in", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: false })));
  renderWithIntl(<MailAccountsPanel initiallyAdding initialProvider="outlook" accountState={accountState} />);
  expect(await screen.findByRole("link", { name: "Continue with Microsoft" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Outlook email address")).not.toBeInTheDocument();
});
it("propagates the selected initial import window to the OAuth authorize link", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: false })));
  renderWithIntl(<MailAccountsPanel initiallyAdding initialProvider="outlook" accountState={accountState} />);
  const select = await screen.findByLabelText("Initial import window");
  fireEvent.change(select, { target: { value: "7" } });
  const link = screen.getByRole("link", { name: "Continue with Microsoft" });
  expect(link.getAttribute("href")).toContain("importDays=7");
});
it("sends purge=true when disconnecting and deleting imported account data", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true, purged: true }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  renderWithIntl(
    <MailAccountsPanel
      accountState={{
        ...accountState,
        accounts: [{ id: "acc-1", email: "work@hollin.jp", provider: "gmail", transport: "gmail_api", status: "connected", enabled: true, aiEnabled: false, sync_actions: false, learningSourceEnabled: false, import_since: "2026-10-17T00:00:00Z", last_sync_at: null, retry_at: null, last_error: null, generation: 1 }],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Actions for work@hollin.jp" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect & delete imported data" }));
  expect(fetchMock).toHaveBeenCalledWith("/api/email/accounts/acc-1?purge=true", expect.objectContaining({ method: "DELETE" }));
});
const outlookAccount = { id: "acc-2", email: "me@outlook.com", provider: "outlook" as const, transport: "graph" as const, status: "connected" as const, enabled: true, aiEnabled: false, sync_actions: true, learningSourceEnabled: false, import_since: "2026-10-17T00:00:00Z", last_sync_at: null, retry_at: null, last_error: null, generation: 1 };
it("tells the person where to remove Outlook consent when disconnecting", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: true })));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  confirm.mockClear();
  renderWithIntl(<MailAccountsPanel accountState={{ ...accountState, accounts: [outlookAccount] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Actions for me@outlook.com" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect" }));
  expect(confirm.mock.calls[0][0]).toContain("account.microsoft.com");
  expect(confirm.mock.calls[0][0]).toContain("Apps and services");
});
it("keeps the consent note on a disconnected Outlook account and marks read-only access", () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: true })));
  renderWithIntl(<MailAccountsPanel accountState={{ ...accountState, accounts: [
    { ...outlookAccount, status: "disconnected" },
    { ...outlookAccount, id: "acc-3", email: "reader@outlook.com", capabilities: { sync: true, send: false, attachments: true, labels: false, folders: true, mailboxActions: "available" } },
  ] }} />);
  expect(screen.getAllByText(/account\.microsoft\.com/)).toHaveLength(1);
  expect(screen.getByText(/Read-only access: mail syncs/)).toBeInTheDocument();
});
it("starts an Outlook reconnect from the stored read-only choice", () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: false })));
  renderWithIntl(<MailAccountConnectForm additional providers={{ outlook: { available: true } }} account={{ id: "acc-3", provider: "outlook", email: "reader@outlook.com", capabilities: { send: false } }} onConnected={async () => {}} />);
  expect(screen.getByRole("checkbox", { name: /Read-only access/ })).toBeChecked();
  expect(screen.getByRole("link", { name: "Continue with Microsoft" }).getAttribute("href")).toContain("readOnly=true");
  fireEvent.click(screen.getByRole("checkbox", { name: /Read-only access/ }));
  expect(screen.getByRole("link", { name: "Continue with Microsoft" }).getAttribute("href")).toContain("readOnly=false");
});
