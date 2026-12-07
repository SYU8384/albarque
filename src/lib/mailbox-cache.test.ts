import { beforeEach, expect, it, vi } from "vitest";
import { cacheMailboxDraft, clearMailboxCacheForUser, invalidateMailboxCaches, loadMailbox, readMailbox, removeMailboxDraft, subscribeMailbox } from "./mailbox-cache";
import type { PendingEmailDraft } from "./types";
const user = "cache-test";
const row = (id: string, state: PendingEmailDraft["state"] = "draft") => ({ id, state, subject: id } as PendingEmailDraft);
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
beforeEach(() => { clearMailboxCacheForUser(user); clearMailboxCacheForUser("other-cache-user"); vi.restoreAllMocks(); });
it("deduplicates cold requests, caches empty lists, and expires after thirty seconds", async () => {
 const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
 const response = deferred<PendingEmailDraft[]>(); const loader = vi.fn().mockReturnValueOnce(response.promise).mockResolvedValue([]);
 const first = loadMailbox(user, "drafts", loader); const second = loadMailbox(user, "drafts", loader);
 expect(first).toBe(second); response.resolve([]); await first;
 await loadMailbox(user, "drafts", loader); expect(loader).toHaveBeenCalledTimes(1);
 clock.mockReturnValue(130_001); await loadMailbox(user, "drafts", loader); expect(loader).toHaveBeenCalledTimes(2);
});
it("isolates mailboxes and users", async () => {
 await loadMailbox(user, "drafts", async () => [row("draft")]);
 await loadMailbox(user, "sent", async () => [row("sent", "sent")]);
 expect(readMailbox(user, "drafts").items?.[0].id).toBe("draft");
 expect(readMailbox(user, "sent").items?.[0].id).toBe("sent");
 expect(readMailbox("other-cache-user", "drafts").items).toBeUndefined();
});
it("fences a late refresh around deletion and preserves tombstones through subsequent loads", async () => {
 await loadMailbox(user, "drafts", async () => [row("A"), row("B")]);
 const stale = deferred<PendingEmailDraft[]>(); const pending = loadMailbox(user, "drafts", () => stale.promise, true);
 removeMailboxDraft(user, row("A")); stale.resolve([row("A"), row("B")]); await pending;
 expect(readMailbox(user, "drafts").items?.map(item => item.id)).toEqual(["B"]);
 await loadMailbox(user, "drafts", async () => [row("A"), row("B")], true);
 expect(readMailbox(user, "drafts").items?.map(item => item.id)).toEqual(["B"]);
});
it("rolls back one failed delete without undoing another delete or a newly saved row", async () => {
 await loadMailbox(user, "drafts", async () => [row("A"), row("B"), row("C")]);
 const restore = removeMailboxDraft(user, row("A"))!; removeMailboxDraft(user, row("B"));
 expect(removeMailboxDraft(user, row("A"))).toBeNull(); cacheMailboxDraft(user, row("new")); restore(new Error("Denied"));
 expect(readMailbox(user, "drafts").items?.map(item => item.id)).toEqual(["new", "A", "C"]);
 expect(readMailbox(user, "drafts").error).toBe("Denied");
});
it("does not repopulate a cleared user from old fetches or rollbacks", async () => {
 await loadMailbox(user, "drafts", async () => [row("A")]); const restore = removeMailboxDraft(user, row("A"))!;
 const response = deferred<PendingEmailDraft[]>(); const pending = loadMailbox(user, "sent", () => response.promise);
 clearMailboxCacheForUser(user); restore(new Error("Denied")); response.resolve([row("old", "sent")]); await pending;
 expect(readMailbox(user, "drafts").items).toBeUndefined(); expect(readMailbox(user, "sent").items).toBeUndefined();
});
it("keeps cached rows on refresh error and supports an explicit retry", async () => {
 await loadMailbox(user, "sent", async () => [row("A", "sent")]);
 await loadMailbox(user, "sent", async () => { throw new Error("Offline"); }, true);
 expect(readMailbox(user, "sent")).toMatchObject({ items: [{ id: "A" }], loading: false, error: "Offline" });
 await loadMailbox(user, "sent", async () => [row("B", "sent")], true);
 expect(readMailbox(user, "sent")).toMatchObject({ items: [{ id: "B" }], error: null });
});
it("invalidates mutations and rejects the previous request even when it resolves last", async () => {
 const old = deferred<PendingEmailDraft[]>(); const loader = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue([row("new")]);
 const unsubscribe = subscribeMailbox(user, "drafts", () => {});
 const pending = loadMailbox(user, "drafts", loader); await Promise.resolve(); invalidateMailboxCaches();
 await loadMailbox(user, "drafts", loader); old.resolve([row("old")]); await pending; unsubscribe();
 expect(readMailbox(user, "drafts").items?.[0].id).toBe("new");
});
it("moves a confirmed send out of Drafts and seeds Sent without treating a partial list as fresh", async () => {
 await loadMailbox(user, "drafts", async () => [row("A")]);
 cacheMailboxDraft(user, { ...row("A", "sent"), sentAt: "2026-10-20T00:00:00Z" });
 expect(readMailbox(user, "drafts").items).toEqual([]); expect(readMailbox(user, "sent").items?.[0].sentAt).toBe("2026-10-20T00:00:00Z");
 const loader = vi.fn().mockResolvedValue([row("A", "sent"), row("older", "sent")]); await loadMailbox(user, "sent", loader);
 expect(loader).toHaveBeenCalledTimes(1); expect(readMailbox(user, "sent").items).toHaveLength(2);
});
