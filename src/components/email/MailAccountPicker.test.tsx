import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { MailAccount } from "@/lib/email-accounts";
import { MailAccountPicker } from "./MailAccountPicker";

vi.mock("next-intl", () => ({ useLocale: () => "en" }));
const accounts = ["personal", "work", "old"].map(id => ({ id, email: `${id}@example.com`, provider: "gmail", enabled: true, status: id === "old" ? "disconnected" : "connected" } as MailAccount));
function setup(selectedIds: string[] = []) {
  const apply = vi.fn().mockResolvedValue(undefined);
  render(<MailAccountPicker accounts={accounts} selectedIds={selectedIds} primaryAccountId="personal" onApply={apply} />);
  fireEvent.click(screen.getByRole("button", { name: selectedIds.length === 1 ? `${selectedIds[0]}@example.com` : "All accounts" }));
  return apply;
}
it("applies checkbox combinations and Only immediately while keeping the picker open", async () => {
  const apply = setup();
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /old@example.com/ }));
  await waitFor(() => expect(apply).toHaveBeenCalledWith(["personal", "work"], "personal"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Show only work@example.com" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Show only work@example.com" }));
  await waitFor(() => expect(apply).toHaveBeenLastCalledWith(["work"], "personal"));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: /work@example.com/ })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /personal@example.com/ })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Show only work@example.com" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /Make .* primary/ })).not.toBeInTheDocument();
});
it("requires one displayed account and permits historical disconnected mail", () => {
  const apply = setup(["work"]);
  expect(screen.getByRole("button", { name: "Show only old@example.com" })).toBeEnabled();
  expect(screen.getByRole("checkbox", { name: /old@example.com/ })).toBeEnabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /work@example.com/ }));
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByRole("checkbox", { name: /work@example.com/ })).toBeChecked();
  expect(screen.getByText("Select at least one account.")).toBeInTheDocument();
});
it("selects all accounts immediately without a fixed list in the URL", async () => {
  const apply = setup(["work"]);
  fireEvent.click(screen.getByRole("checkbox", { name: /^All accounts/ }));
  await waitFor(() => expect(apply).toHaveBeenCalledWith([], "personal"));
});
it("leaves All accounts selected when it is already active", () => {
  const apply = setup();
  fireEvent.click(screen.getByRole("checkbox", { name: /^All accounts/ }));
  expect(screen.getByRole("checkbox", { name: /^All accounts/ })).toBeChecked();
  expect(apply).not.toHaveBeenCalled();
});
it("rolls back a failed change and allows retry", async () => {
  const apply = setup(["work"]);
  apply.mockRejectedValueOnce(new Error("Account disconnected. Reconnect first."));
  fireEvent.click(screen.getByRole("button", { name: "Show only personal@example.com" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Account disconnected");
  expect(screen.getByRole("checkbox", { name: /work@example.com/ })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /personal@example.com/ })).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Show only personal@example.com" }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "work@example.com" })).toHaveFocus();
});
it("prevents overlapping saves", async () => {
  const apply = setup();
  let finish!: () => void;
  apply.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole("checkbox", { name: /old@example.com/ }));
  expect(screen.getByRole("button", { name: "Show only work@example.com" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Show only work@example.com" }));
  expect(apply).toHaveBeenCalledTimes(1);
  finish();
  await waitFor(() => expect(screen.getByRole("button", { name: "Show only work@example.com" })).toBeEnabled());
});
it("supports keyboard-only focus, combined selection, trigger labels and resetting all accounts", async () => {
  const user = userEvent.setup();
  function ControlledPicker() {
    const [selected, setSelected] = useState<string[]>([]);
    return <MailAccountPicker accounts={accounts} selectedIds={selected} primaryAccountId="personal" onApply={async ids => { setSelected(ids); }} />;
  }
  render(<ControlledPicker />);
  await user.click(screen.getByRole("button", { name: "All accounts" }));
  const onlyWork = screen.getByRole("button", { name: "Show only work@example.com" });
  onlyWork.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "work@example.com" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("checkbox", { name: "All accounts" })).toBePartiallyChecked();
  await user.click(screen.getByRole("checkbox", { name: /personal@example.com/ }));
  expect(screen.getByRole("button", { name: "2 accounts" })).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "All accounts" }));
  expect(screen.getByRole("button", { name: "All accounts" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show only old@example.com" }));
  expect(screen.getByRole("button", { name: "old@example.com" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "old@example.com" })).toHaveFocus();
});

it("does not save again when only one account exists", () => {
  const apply = vi.fn();
  render(<MailAccountPicker accounts={[accounts[0]]} selectedIds={[]} primaryAccountId={null} onApply={apply} />);
  fireEvent.click(screen.getByRole("button", { name: "All accounts" }));
  expect(screen.getByRole("button", { name: "Show only personal@example.com" })).toBeDisabled();
  expect(apply).not.toHaveBeenCalled();
});

it("handles an empty account list", () => {
  render(<MailAccountPicker accounts={[]} selectedIds={[]} primaryAccountId={null} onApply={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "All accounts" }));
  expect(screen.getByRole("checkbox", { name: "All accounts" })).toBeDisabled();
  expect(screen.getByText("Connect an email account in Settings.")).toBeInTheDocument();
});
it("provides a native settings link outside the client workspace router", () => {
  setup();
  const link = screen.getByRole("link", { name: "Manage accounts" });
  expect(link).toHaveAttribute("href", "/settings/email");
  // A normal browser navigation must survive stale Next.js workspace route state.
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  link.addEventListener("click", event => {
    expect(event.defaultPrevented).toBe(false);
    event.preventDefault(); // jsdom has no document navigation; browser coverage follows the link.
  }, { once: true });
  link.dispatchEvent(click);
});

it("displays sync health in account rows and allows manual sync", async () => {
  const syncAccounts: MailAccount[] = [
    { id: "acc1", email: "good@example.com", provider: "gmail", enabled: true, status: "connected", last_sync_at: new Date().toISOString() } as MailAccount,
    { id: "acc2", email: "failing@example.com", provider: "gmail", enabled: true, status: "connected", last_error: "Sync quota exceeded" } as MailAccount,
  ];
  const apply = vi.fn().mockResolvedValue(undefined);
  const onSync = vi.fn().mockResolvedValue(undefined);
  render(<MailAccountPicker accounts={syncAccounts} selectedIds={[]} primaryAccountId="acc1" onApply={apply} onSync={onSync} />);

  const trigger = screen.getByRole("button", { name: /All accounts/i });

  // Open dialog
  fireEvent.click(trigger);
  expect(screen.getByText(/Check failed \(retrying\)/)).toBeInTheDocument();
  expect(screen.getByText(/Synced/)).toBeInTheDocument();

  // Sync now button invokes onSync
  const syncBtn = screen.getByRole("button", { name: "Sync now" });
  fireEvent.click(syncBtn);
  await waitFor(() => expect(onSync).toHaveBeenCalledTimes(1));
});

