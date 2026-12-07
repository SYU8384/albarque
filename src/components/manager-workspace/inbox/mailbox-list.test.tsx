import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { StandaloneMailboxPanel } from "./mailbox-panel";
import { clearMailboxCacheForUser, readMailbox } from "@/lib/mailbox-cache";
import type { PendingEmailDraft } from "@/lib/types";
const mocks = vi.hoisted(() => ({ list: vi.fn(), remove: vi.fn(), save: vi.fn() }));
vi.mock("next-intl", async () => {
  const en = (await import("../../../../messages/en.json")).default as unknown as Record<string, Record<string, string>>;
  return { useLocale: () => "en", useTranslations: (namespace: string) => (key: string) => en[namespace]?.[key] ?? key };
});
vi.mock("@/components/email/use-mail-accounts", () => ({ useMailAccounts: () => ({ enabled: false, accounts: [], refresh: vi.fn() }) }));
vi.mock("../ManagerWorkspaceProvider", () => ({ useManagerWorkspace: () => ({ userId: "mailbox-list-test", workspace: { emailDraftingPreferences: {} } }) }));
vi.mock("../ApprovalInbox", () => ({ ApprovalInbox: () => null }));
vi.mock("@/lib/api/email-drafts", async original => ({ ...await original<typeof import("@/lib/api/email-drafts")>(), listMailboxDrafts: mocks.list, deleteEmailDraft: mocks.remove, upsertComposeDraft: mocks.save, getComposeContext: async () => ({ recipients: [] }) }));
const row = (id: string): PendingEmailDraft => ({ id, provider: "gmail", fromEmail: "me@example.com", toEmail: "recipient@example.com", subject: id, suggestedReply: "Body", summary: "", actionItems: [], attachments: [], state: "draft", receivedAt: "2025-01-01T00:00:00Z", updatedAt: "2026-10-20T00:00:00Z", createdAt: "2026-10-01T00:00:00Z" } as PendingEmailDraft);
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
beforeEach(() => { clearMailboxCacheForUser("mailbox-list-test"); vi.clearAllMocks(); mocks.list.mockResolvedValue([row("One"), row("Two")]); mocks.remove.mockResolvedValue(undefined); });
function mount() { return render(<StandaloneMailboxPanel initialMode="drafts" onClose={() => {}} onDraftSaved={() => {}} />); }
it("removes a draft before a slow deletion finishes, keeps other deletes enabled, and restores on failure", async () => {
 const deletion = deferred<void>(); mocks.remove.mockReturnValueOnce(deletion.promise);
 mount(); await screen.findByText("One"); fireEvent.click(screen.getByRole("button", { name: "Delete draft One" }));
 expect(screen.queryByText("One")).not.toBeInTheDocument();
 expect(screen.getByRole("button", { name: "Delete draft Two" })).toBeEnabled();
 await act(async () => { deletion.reject(new Error("Deletion refused")); });
 expect(await screen.findByText("One")).toBeInTheDocument(); expect(screen.getByText("Deletion refused")).toBeInTheDocument();
});
it("reopens the cached mailbox without a second network wait", async () => {
 const panel = mount(); await screen.findByText("One"); await act(async () => {}); panel.unmount(); mocks.list.mockReturnValue(new Promise(() => {})); await act(async () => { mount(); });
 expect(screen.getByText("One")).toBeInTheDocument(); expect(mocks.list).toHaveBeenCalledTimes(1);
});
it("shows creation dates rather than last edit dates", async () => {
 mount(); await screen.findByText("One"); await waitFor(() => expect(document.querySelector('time[datetime="2026-10-01T00:00:00Z"]')).not.toBeNull());
 expect(document.querySelector('time[datetime="2026-10-20T00:00:00Z"]')).toBeNull();
});
it("does not flash Drafts content or errors under Sent while requests complete out of order", async () => {
 const sent = deferred<PendingEmailDraft[]>(); mocks.list.mockImplementation((mailbox: string) => mailbox === "sent" ? sent.promise : Promise.resolve([row("One")]));
 mount(); await screen.findByText("One"); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sent" })); });
 expect(screen.queryByText("One")).not.toBeInTheDocument(); expect(screen.getByText("Loading...")).toBeInTheDocument();
 await act(async () => { sent.resolve([{ ...row("Sent item"), state: "sent", sentAt: "2026-10-03T00:00:00Z" }]); });
 expect(screen.getByText("Sent item")).toBeInTheDocument(); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Drafts" })); });
 expect(screen.getByText("One")).toBeInTheDocument(); expect(screen.queryByText("Sent item")).not.toBeInTheDocument();
});
it("does not repopulate a cleared user cache or fire save callbacks after the panel unmounts", async () => {
 const save = deferred<{ draft: PendingEmailDraft }>(); mocks.save.mockReturnValue(save.promise);
 const onSaved = vi.fn();
 const panel = render(<StandaloneMailboxPanel initialMode="compose" onClose={() => {}} onDraftSaved={onSaved} />);
 fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Pending" } });
 fireEvent.click(screen.getByRole("button", { name: "Save draft" })); panel.unmount(); clearMailboxCacheForUser("mailbox-list-test");
 await act(async () => { save.resolve({ draft: row("Late save") }); });
 expect(readMailbox("mailbox-list-test", "drafts").items).toBeUndefined(); expect(onSaved).not.toHaveBeenCalled();
});
