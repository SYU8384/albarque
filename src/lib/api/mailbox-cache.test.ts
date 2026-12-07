import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearMailboxCacheForUser, loadMailbox, readMailbox } from "../mailbox-cache";
import { listMailboxDrafts, sendEmailDraft } from "./email-drafts";
import { saveManualDraft } from "./email-messages";
import { runApprovalBatch } from "./approvals";
import type { PendingEmailDraft } from "../types";
const user = "mailbox-api-test";
const row = (id: string) => ({ id, state: "draft" } as PendingEmailDraft);
beforeEach(() => clearMailboxCacheForUser(user));
afterEach(() => { clearMailboxCacheForUser(user); vi.unstubAllGlobals(); });
it("refreshes cached mailboxes after a manual Inbox draft save and email review action", async () => {
 const loader = vi.fn().mockResolvedValueOnce([row("old")]).mockResolvedValue([row("new")]);
 await loadMailbox(user, "drafts", loader); vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ draft: row("new"), outcomes: [] })));
 await saveManualDraft("message", { suggestedReply: "Body", subject: "Subject", toEmails: [], ccEmails: [], bccEmails: [], replyMode: "custom", composeSignature: {} });
 await loadMailbox(user, "drafts", loader); expect(readMailbox(user, "drafts").items?.[0].id).toBe("new");
 await runApprovalBatch({ action: "dismiss", items: [{ kind: "email_reply", id: "new" }] });
 await loadMailbox(user, "drafts", loader); expect(loader).toHaveBeenCalledTimes(3);
});
it("refreshes Sent after an uncertain send fails, without claiming a successful send", async () => {
 const loader = vi.fn().mockResolvedValue([]); await loadMailbox(user, "sent", loader);
 vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "Check Sent" }, { status: 409 })));
 await expect(sendEmailDraft("draft")).rejects.toThrow("Check Sent");
 await loadMailbox(user, "sent", loader); expect(loader).toHaveBeenCalledTimes(2);
});
it("retains known rows and exposes a retryable error when a 200 mailbox response is malformed", async () => {
 await loadMailbox(user, "drafts", async () => [row("saved")]);
 vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ unexpected: [] })));
 await loadMailbox(user, "drafts", listMailboxDrafts, true);
 expect(readMailbox(user, "drafts")).toMatchObject({ items: [{ id: "saved" }], error: "Could not load mail." });
});
