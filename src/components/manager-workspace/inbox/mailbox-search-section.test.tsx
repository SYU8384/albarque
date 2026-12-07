import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import ja from "@/messages/ja.json";
import zh from "@/messages/zh-CN.json";
import type { MailAccount } from "@/lib/email-accounts";
import type { Outcome } from "@/lib/api/outcome";
import type { MailboxSearchPayload } from "@/lib/mail-accounts-client";
import type { InboxMessageListItem } from "@/lib/types";
import { getEmailMessageActionModelV2 } from "./email-action-model";
import { MailboxSearchSection, mailboxSearchAccounts, useMailboxSearch } from "./mailbox-search-section";
import { InboxMessageListRow } from "./message-list-row";

const account = (id: string, patch: Partial<MailAccount> = {}): MailAccount => ({
  id, provider: "gmail", transport: "gmail_api", email: `${id}@example.com`, status: "connected", sync_actions: true,
  import_since: "2026-11-01T00:00:00Z", last_sync_at: null, retry_at: null, last_error: null, generation: 1, ...patch,
});
function message(id: string, disposition: "inbox" | "archived" = "archived"): InboxMessageListItem {
  return {
    id, fromEmail: "old@example.com", sender: "Old <old@example.com>", recipients: ["a@example.com"],
    subject: `Contract ${id}`, preview: "Signed copy", attachments: [], receivedAt: "2023-04-01T09:00:00Z",
    workflowState: "fyi", replyState: "none", workState: "none", recommendedAction: "none", urgencyReasons: [],
    managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false,
    triage: { queue: "fyi", priority: "low", disposition, flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 2 },
  };
}

function Harness({ accounts, query, search, onLongPress = vi.fn(), onSelect = vi.fn(), shownIds, onImported }: {
  accounts: MailAccount[]; query: string;
  search: (accountId: string, query: string) => Promise<Outcome<MailboxSearchPayload>>;
  onLongPress?: (message: InboxMessageListItem) => void; onSelect?: (message: InboxMessageListItem) => void;
  shownIds?: Set<string>; onImported?: () => void;
}) {
  const state = useMailboxSearch(query, search, onImported);
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      <MailboxSearchSection accounts={accounts} state={state} shownIds={shownIds} renderRow={(item) => (
        <InboxMessageListRow key={item.id} message={item} checked={false} selected={false} pinBusy={false}
          onMarkerCommand={vi.fn()} onLongPress={(m) => onLongPress(m)} onSelect={() => onSelect(item)} />
      )} />
    </NextIntlClientProvider>
  );
}
const ok = (value: MailboxSearchPayload): Outcome<MailboxSearchPayload> => ({ ok: true, status: 200, value });

describe("Search all of <address>", () => {
  it("is offered for connected mailboxes the server can search, within the account filter", () => {
    const accounts = [
      account("gmail"), account("outlook", { transport: "graph", provider: "outlook" }), account("imap", { transport: "imap_smtp", provider: "imap" }),
      account("legacy", { transport: "legacy_smtp" }), account("paused", { enabled: false }), account("reauth", { status: "reauth_required" }),
    ];
    expect(mailboxSearchAccounts(accounts, []).map(a => a.id)).toEqual(["gmail", "outlook", "imap"]);
    expect(mailboxSearchAccounts(accounts, ["outlook", "legacy"]).map(a => a.id)).toEqual(["outlook"]);
  });

  it("shows one action per account and searches only when clicked", async () => {
    const search = vi.fn(async () => ok({ messages: [message("m1")], imported: 1 }));
    const onImported = vi.fn();
    render(<Harness accounts={[account("work"), account("home")]} query="contract" search={search} onImported={onImported} />);
    expect(screen.getByRole("button", { name: "Search all of work@example.com" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search all of home@example.com" })).toBeTruthy();
    expect(search).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Search all of work@example.com" })); });
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith("work", "contract");
    expect(screen.getByText("More from work@example.com")).toBeTruthy();
    expect(screen.getByText("1 older message was added. It was not sorted automatically.")).toBeTruthy();
    expect(screen.getByText("Contract m1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search all of home@example.com" })).toBeTruthy();
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it("renders nothing without a query", () => {
    const { container } = render(<Harness accounts={[account("work")]} query="  " search={vi.fn()} />);
    expect(container.querySelector("[data-testid=mailbox-search]")).toBeNull();
  });

  it("gives matches the regular row: selecting opens them and right-click opens the action menu", async () => {
    const onLongPress = vi.fn(), onSelect = vi.fn();
    render(<Harness accounts={[account("work")]} query="contract" onLongPress={onLongPress} onSelect={onSelect}
      search={async () => ok({ messages: [message("m1")], imported: 0 })} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Search all of/ })); });
    const row = screen.getByText("Contract m1").closest("[role=option]") ?? screen.getByText("Contract m1");
    fireEvent.contextMenu(row);
    expect(onLongPress).toHaveBeenCalledWith(expect.objectContaining({ id: "m1" }));
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "m1" }));
  });

  it("does not list a match twice when the local results already show it", async () => {
    render(<Harness accounts={[account("work")]} query="contract" shownIds={new Set(["m1"])}
      search={async () => ok({ messages: [message("m1")], imported: 0 })} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Search all of/ })); });
    expect(screen.queryByText("Contract m1")).toBeNull();
    expect(screen.getByText("Every match in work@example.com is already listed above.")).toBeTruthy();
  });

  it("says try again in a moment on a rate limit, and lets the user retry", async () => {
    const search = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 429, code: "MAIL_SEARCH_RATE_LIMITED", body: {} })
      .mockResolvedValueOnce(ok({ messages: [], imported: 0 }));
    render(<Harness accounts={[account("work")]} query="contract" search={search} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Search all of/ })); });
    expect(screen.getByRole("alert").textContent).toBe("The mailbox is busy. Try again in a moment.");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Search all of/ })); });
    expect(screen.getByText("Nothing else in work@example.com matches.")).toBeTruthy();
  });

  it("starts over for a new query", async () => {
    const search = vi.fn(async () => ok({ messages: [message("m1")], imported: 0 }));
    const { rerender } = render(<Harness accounts={[account("work")]} query="contract" search={search} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Search all of/ })); });
    rerender(<Harness accounts={[account("work")]} query="invoice" search={search} />);
    expect(screen.queryByText("Contract m1")).toBeNull();
    expect(screen.getByRole("button", { name: /Search all of/ })).toBeTruthy();
  });

  it("offers the same actions as other mail in the same mailbox state", () => {
    const inbox = message("in", "inbox"), archived = message("ar", "archived");
    const inboxModel = getEmailMessageActionModelV2(inbox, inbox.triage);
    expect(inboxModel.replyActions.map(action => action.kind)).toContain("manual_reply");
    expect(inboxModel.supportActions.map(action => action.kind)).toContain("forward");
    expect(inboxModel.moveActions.map(action => action.command)).toContain("archive");
    expect(inboxModel.dangerActions.map(action => action.command)).toEqual(["mark_spam", "mark_trash"]);
    const archivedModel = getEmailMessageActionModelV2(archived, archived.triage);
    expect(archivedModel.workAction?.command).toBe("restore");
    expect(archivedModel.openAction?.kind).toBe("open");
    expect(archivedModel.dangerActions.map(action => action.command)).toEqual(["mark_trash"]);
  });

  it("has every string in Japanese and Simplified Chinese", () => {
    expect(Object.keys(ja.mailboxSearch).sort()).toEqual(Object.keys(en.mailboxSearch).sort());
    expect(Object.keys(zh.mailboxSearch).sort()).toEqual(Object.keys(en.mailboxSearch).sort());
  });
});
