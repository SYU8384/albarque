import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { MailAccountsPanel } from "./MailAccountsPanel";
import type { MailAccount } from "@/lib/email-accounts";

const account: MailAccount = { id: "mail", provider: "126", transport: "imap_smtp", email: "fixture@126.com", status: "connected", sync_actions: false, import_since: "2026-10-01T00:00:00Z", last_sync_at: null, retry_at: null, last_error: null, generation: 1 };
function state(value: Partial<MailAccount> = {}, refresh = vi.fn().mockResolvedValue(undefined)) {
  return { accounts: [{ ...account, ...value }], primaryAccountId: null, loaded: true, savePrimaryAccount: async () => {}, providers: { "126": { available: true } }, enabled: true, additional: true, error: false, refresh };
}
afterEach(() => vi.unstubAllGlobals());
it("exposes reconnection without opening details or leaking provider errors", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: false })));
  renderWithIntl(<MailAccountsPanel accountState={state({ status: "reauth_required", last_error: "private-provider-response" })} />);
  expect(screen.queryByRole("heading", { name: "Outgoing servers (SMTP)" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reconnect account" })).toBeVisible();
  expect(screen.queryByText("private-provider-response")).not.toBeInTheDocument();
  expect(screen.getByText("Import from").closest("details")).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText(account.email));
  expect(screen.getByText("Import from")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Add account" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Reconnect account" }));
  expect(screen.getByLabelText("Email address")).toHaveValue("fixture@126.com");
});
it("shows progress, prevents duplicate syncs, and refreshes failures", async () => {
  let complete!: (response: Response) => void;
  const refresh = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn().mockImplementation((url: string) => url.endsWith("/sync") ? new Promise<Response>(resolve => { complete = resolve; }) : Promise.resolve(Response.json({ pending: false })));
  vi.stubGlobal("fetch", fetch);
  renderWithIntl(<MailAccountsPanel accountState={state({}, refresh)} />);
  const button = screen.getByRole("button", { name: "Sync this account" });
  fireEvent.click(button); fireEvent.click(button);
  expect(screen.getByText("Syncing mail…")).toBeVisible();
  expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/sync"))).toHaveLength(1);
  complete(Response.json({ error: "private-server-error" }, { status: 503 }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(await screen.findByText(/Account operation failed/)).toBeVisible();
  expect(screen.queryByText("private-server-error")).not.toBeInTheDocument();
});
it("shows a retry time and blocks sync during backoff", () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: false })));
  renderWithIntl(<MailAccountsPanel accountState={state({ last_error: "failure", retry_at: "2099-11-01T00:00:00Z" })} />);
  expect(screen.getByText("Retry after").closest("details")).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText(account.email));
  expect(screen.getByText("Retry after")).toBeVisible();
  expect(screen.getByRole("button", { name: "Sync this account" })).toBeDisabled();
});

it("sets the primary sender from account management and refreshes the saved state", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ pending: false })));
  vi.stubGlobal("fetch", fetch);
  renderWithIntl(<MailAccountsPanel accountState={state({}, refresh)} />);
  fireEvent.click(screen.getByText(account.email));
  fireEvent.click(screen.getByRole("button", { name: `Make ${account.email} primary` }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/accounts/primary", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ accountId: account.id }),
  }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(screen.getByText("Saved.")).toBeInTheDocument();
});

it.each([{ status: "disconnected" as const }, { enabled: false }])("does not make an unavailable account primary: %j", async value => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: false })));
  renderWithIntl(<MailAccountsPanel accountState={state(value)} />);
  fireEvent.click(screen.getByText(account.email));
  expect(screen.getByRole("button", { name: `Make ${account.email} primary` })).toBeDisabled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Add account" })).toBeEnabled());
});

it("shows the saved primary account and does not save it again", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ pending: false })));
  renderWithIntl(<MailAccountsPanel accountState={{ ...state(), primaryAccountId: account.id }} />);
  expect(screen.getByText("Primary")).toBeInTheDocument();
  fireEvent.click(screen.getByText(account.email));
  expect(screen.getByRole("button", { name: `Make ${account.email} primary` })).toBeDisabled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Add account" })).toBeEnabled());
});

it("keeps primary-account failures retryable without showing provider errors", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn().mockImplementation((url: string) => Promise.resolve(url.endsWith("/primary")
    ? Response.json({ error: "private-server-error" }, { status: 503 }) : Response.json({ pending: false })));
  vi.stubGlobal("fetch", fetch);
  renderWithIntl(<MailAccountsPanel accountState={state({}, refresh)} />);
  fireEvent.click(screen.getByText(account.email));
  const button = screen.getByRole("button", { name: `Make ${account.email} primary` });
  fireEvent.click(button);
  expect(await screen.findByText(/Account operation failed/)).toBeInTheDocument();
  expect(screen.queryByText("private-server-error")).not.toBeInTheDocument();
  await waitFor(() => expect(button).toBeEnabled());
  expect(refresh).toHaveBeenCalledOnce();
});
