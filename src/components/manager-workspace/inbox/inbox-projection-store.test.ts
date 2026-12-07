import { afterEach, describe, expect, it, vi } from "vitest";
import type { BulkMessageActionBody } from "@/lib/api/email-messages";
import { normalizeInboxQuery, parseInboxQueryParams, storedInboxWorkflows, type InboxQuery } from "@/lib/inbox-query";
import type { EmailMessageCommand, InboxMessageListItem } from "@/lib/types";
import { clearInboxCacheForUser, emptyInboxCounts, getCachedInboxPage, inboxCacheKey } from "../inbox-cache";
import {
  InboxProjectionStore, isCurrentInboxResponse, type InboxCommandHost, type InboxProjectionTransport,
} from "./inbox-projection-store";

const USER = "projection-store-user";
const important = normalizeInboxQuery({ workflows: ["important"] })!;
const fyi = normalizeInboxQuery({ workflows: ["fyi"] })!;

function message(id: string, workflowState: InboxMessageListItem["workflowState"] = "important", overrides: Partial<InboxMessageListItem> = {}) {
  return {
    id, sender: "s@example.com", subject: id, receivedAt: "2026-10-01T00:00:00.000Z", workflowState, isUnread: true,
    triage: { queue: "review", disposition: "inbox", updatedAt: "2026-10-01T00:00:00.000Z" }, ...overrides,
  } as InboxMessageListItem;
}

type Kind = "page" | "counts" | "navigation" | "command" | "bulk" | "open";
type Pending = { kind: Kind; key: string; cursor?: string; body?: unknown; respond(value?: unknown): void; fail(message: string): void };

/** What a saved command does to the server's copy of a message. */
const commandEffects: Partial<Record<EmailMessageCommand, Partial<InboxMessageListItem>>> = {
  archive: { workflowState: "done" },
  mark_fyi: { workflowState: "fyi" },
  pin: { isPinned: true },
  unpin: { isPinned: false },
  flag: { isFlagged: true },
};

/**
 * An in-memory server. Every request waits until the test answers it, so a test can answer them in
 * any order. With `honourAbort` false an aborted request still answers, as a response already on
 * the wire would, which leaves the store's stale-response rule as the only guard.
 */
function memoryServer(initial: InboxMessageListItem[], options: { pageSize?: number; honourAbort?: boolean } = {}) {
  let messages = initial;
  const pageSize = options.pageSize ?? 50;
  const pending: Pending[] = [];
  const matching = (query: InboxQuery) => {
    const scope = storedInboxWorkflows(query.workflows);
    return messages.filter(item => (!scope.length || scope.includes(item.workflowState)) && (!query.unread || item.isUnread));
  };
  const counts = () => {
    const all = emptyInboxCounts(), unread = emptyInboxCounts();
    for (const item of messages) { all[item.workflowState]++; if (item.isUnread) unread[item.workflowState]++; }
    return { counts: all, unreadCounts: unread };
  };
  const update = (ids: string[], patch: Partial<InboxMessageListItem>) => {
    messages = messages.map(item => ids.includes(item.id) ? { ...item, ...patch } : item);
  };
  function defer<T>(entry: Pick<Pending, "kind" | "key" | "cursor" | "body">, answer: () => T, signal?: AbortSignal | null) {
    return new Promise<T>((resolve, reject) => {
      pending.push({ ...entry, respond: value => resolve(value === undefined ? answer() : value as T), fail: text => reject(new Error(text)) });
      if (options.honourAbort !== false) signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  }
  const transport: InboxProjectionTransport = {
    mailMessages: {
      queryEmailMessages: ((params: URLSearchParams, init?: RequestInit) => {
        const parsed = parseInboxQueryParams(params);
        if (!parsed.ok) throw new Error(parsed.error);
        const cursor = params.get("cursor") ?? undefined;
        return defer({ kind: "page", key: inboxCacheKey(parsed.query), cursor }, () => {
          const all = matching(parsed.query);
          const start = cursor ? Number(cursor) : 0;
          const end = start + pageSize;
          return { ok: true, payload: {
            messages: all.slice(start, end), hasPinned: false, hasUnpinned: true,
            ...(end < all.length ? { nextCursor: String(end) } : {}),
            ...(params.get("includeCounts") === "false" ? {} : counts()),
          } };
        }, init?.signal);
      }) as InboxProjectionTransport["mailMessages"]["queryEmailMessages"],
      runEmailMessageCommand: ((id: string, command: EmailMessageCommand) =>
        defer({ kind: "command", key: `${command}:${id}` }, () => {
          update([id], commandEffects[command] ?? {});
          return { message: messages.find(item => item.id === id) };
        })) as InboxProjectionTransport["mailMessages"]["runEmailMessageCommand"],
      runBulkMessageAction: (body: BulkMessageActionBody) => defer({ kind: "bulk", key: body.action, body }, () => {
        const ids = body.messageIds ?? [];
        if (body.action === "mark_read" || body.action === "mark_unread") update(ids, { isUnread: body.action === "mark_unread" });
        if (body.action === "move_done") update(ids, { workflowState: "done" });
        return { updated: ids, updatedCount: ids.length };
      }),
      markEmailMessageOpened: (id: string) => defer({ kind: "open", key: id }, () => {
        update([id], { isUnread: false });
        return { openedAt: "2026-12-01T00:00:00.000Z" };
      }),
    },
    mailInbox: {
      getInboxCountSnapshot: (query, signal) => defer({ kind: "counts", key: inboxCacheKey(query) }, counts, signal),
      getInboxUnreadCounts: () => defer({ kind: "navigation", key: "" }, () => counts().unreadCounts),
    },
  };
  /** Answers the oldest waiting request that matches, with what the server holds, `value`, or `error`. */
  function answer(kind: Kind, match: Partial<Pick<Pending, "key" | "cursor">> = {}, outcome: { error?: string; value?: unknown } = {}) {
    const index = pending.findIndex(entry => entry.kind === kind &&
      (match.key === undefined || entry.key === match.key) && (!("cursor" in match) || entry.cursor === match.cursor));
    if (index === -1) throw new Error(`No waiting ${kind} request`);
    const [entry] = pending.splice(index, 1);
    if (outcome.error) entry.fail(outcome.error);
    else entry.respond(outcome.value);
  }
  const waiting = (kind: Kind, key?: string) => pending.filter(entry => entry.kind === kind && (key === undefined || entry.key === key));
  return { transport, pending, answer, waiting, setMessages(next: InboxMessageListItem[]) { messages = next; } };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const ids = (store: InboxProjectionStore) => store.getSnapshot().page.messages.map(item => item.id);
const row = (store: InboxProjectionStore, id: string) => store.getSnapshot().page.messages.find(item => item.id === id)!;

/** A surface that records what the store asks of it. It shows the Important status unless told otherwise. */
function recordingHost(view: Partial<InboxCommandHost["view"]> = {}) {
  const log: string[] = [];
  const notices: Array<{ tone: string; body: string; durationMs: number }> = [];
  const host: InboxCommandHost = {
    view: { statuses: ["important"], snoozed: false, muted: false, ...view },
    captureSelection: () => () => { log.push("restore-selection"); },
    messagesLeftView: messageIds => { log.push(`left ${messageIds.join(",")}`); },
    messageDroppedInPlace: messageId => { log.push(`dropped ${messageId}`); },
    captureLayout: () => { log.push("layout"); },
    reconcileOutsidePages: messageId => { log.push(`outside ${messageId}`); },
    refreshCategoryCounts: () => { log.push("category-counts"); },
    adjustCategoryUnread: (item, delta) => { log.push(`category-unread ${item.id} ${delta}`); },
    confirmDestructive: () => true,
    clearSelection: () => { log.push("clear-selection"); },
    notify: notice => { notices.push(notice); },
  };
  return { host, log, notices };
}

function createStore(server: ReturnType<typeof memoryServer>, query = important, view?: Partial<InboxCommandHost["view"]>) {
  const store = new InboxProjectionStore({
    userId: USER, transport: server.transport, initialQuery: query, fallbackMessages: [], mailSetupReady: true, isHidden: () => false,
  });
  store.setGates({ active: true, readerOpen: false, preferencesReady: true });
  const surface = recordingHost(view);
  store.setHost(surface.host);
  store.attach();
  return Object.assign(store, { surface });
}

async function loaded(store: InboxProjectionStore, server: ReturnType<typeof memoryServer>, query: InboxQuery) {
  store.setActiveQuery(query);
  const done = store.load();
  await flush();
  server.answer("page", { key: inboxCacheKey(query), cursor: undefined });
  await done;
  await flush();
}

afterEach(() => clearInboxCacheForUser(USER));

describe("the stale-response rule", () => {
  const clock = { alive: true, generation: 3, activeQueryKey: "a", readRevision: 2, cacheEpoch: 1 };
  it("checks only what the request knew", () => {
    expect(isCurrentInboxResponse({ readRevision: 2, generation: 3, queryKey: "a" }, clock)).toBe(true);
    expect(isCurrentInboxResponse({ readRevision: 2, cacheEpoch: 1 }, clock)).toBe(true);
    expect(isCurrentInboxResponse({ readRevision: 2, generation: 2 }, clock)).toBe(false);
    expect(isCurrentInboxResponse({ readRevision: 2, queryKey: "b" }, clock)).toBe(false);
    expect(isCurrentInboxResponse({ readRevision: 1 }, clock)).toBe(false);
    expect(isCurrentInboxResponse({ readRevision: 2, cacheEpoch: 0 }, clock)).toBe(false);
    expect(isCurrentInboxResponse({ readRevision: 2, superseded: true }, clock)).toBe(false);
    expect(isCurrentInboxResponse({ readRevision: 2 }, { ...clock, alive: false })).toBe(false);
    const controller = new AbortController();
    controller.abort();
    expect(isCurrentInboxResponse({ readRevision: 2, signal: controller.signal }, clock)).toBe(false);
  });
});

describe("loading", () => {
  it.each(["newer first", "older first"])("keeps the page of the current view when responses arrive %s", async (order) => {
    const server = memoryServer([message("i1"), message("f1", "fyi")], { honourAbort: false });
    const store = createStore(server);
    const first = store.load();
    await flush();
    store.setActiveQuery(fyi);
    const second = store.load();
    await flush();
    const answers = [() => server.answer("page", { key: inboxCacheKey(fyi) }), () => server.answer("page", { key: inboxCacheKey(important) })];
    if (order === "older first") answers.reverse();
    for (const respond of answers) { respond(); await flush(); }
    await Promise.all([first, second]);
    expect(ids(store)).toEqual(["f1"]);
    expect(store.getSnapshot().pageKey).toBe(inboxCacheKey(fyi));
    expect(store.getSnapshot().loading).toBe(false);
  });

  it("drops a read that a newer change made stale, then reads again", async () => {
    const server = memoryServer([message("i1")]);
    const store = createStore(server);
    const first = store.load();
    await flush();
    server.setMessages([message("i1"), message("i2")]);
    void store.load({ background: true });
    server.answer("page");
    await first;
    await flush();
    expect(ids(store)).toEqual([]);
    server.answer("page");
    await flush();
    expect(ids(store)).toEqual(["i1", "i2"]);
  });

  it("publishes the exact counts that arrive after the rows", async () => {
    const server = memoryServer([message("i1"), message("i2", "important", { isUnread: false }), message("f1", "fyi")]);
    const store = createStore(server);
    await loaded(store, server, important);
    expect(store.getSnapshot().page.countsExact).toBe(false);
    server.answer("counts");
    await flush();
    const { countSnapshot, page } = store.getSnapshot();
    expect(countSnapshot?.snapshot.counts).toMatchObject({ important: 2, fyi: 1 });
    expect(countSnapshot?.snapshot.unreadCounts).toMatchObject({ important: 1 });
    expect(page.countsExact).toBe(true);
    expect(store.view(important).unreadCounts).toMatchObject({ important: 1 });
  });

  it("moves the unread counts with a read change still being saved", async () => {
    const server = memoryServer([message("i1"), message("i2")]);
    const store = createStore(server);
    await loaded(store, server, important);
    server.answer("counts");
    await flush();
    store.openMessage(row(store, "i1"));
    expect(row(store, "i1").isUnread).toBe(false);
    expect(store.getSnapshot().countSnapshot?.snapshot.unreadCounts.important).toBe(1);
  });

  it("tells the surface about a failure once, until the User retries", async () => {
    const server = memoryServer([]);
    const store = createStore(server);
    const errors = vi.fn();
    store.setEvents({ error: errors });
    for (let attempt = 0; attempt < 2; attempt++) {
      const load = store.load();
      await flush();
      server.answer("page", {}, { error: "Could not load Inbox." });
      await load;
    }
    expect(errors).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().error).toBe("Could not load Inbox.");
    store.retry();
    await flush();
    server.answer("page", {}, { error: "Could not load Inbox." });
    await flush();
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it("shows the cached page at once when the User returns to a view", async () => {
    const server = memoryServer([message("i1"), message("f1", "fyi")]);
    const store = createStore(server);
    await loaded(store, server, important);
    await loaded(store, server, fyi);
    expect(store.view(important).page?.messages.map(item => item.id)).toEqual(["i1"]);
    store.setActiveQuery(important);
    const back = store.load();
    expect(ids(store)).toEqual(["i1"]);
    expect(store.getSnapshot().pageKey).toBe(inboxCacheKey(important));
    await flush();
    server.answer("page", { key: inboxCacheKey(important) });
    await back;
  });
});

describe("loading more", () => {
  it("adds the next page without repeating messages the list already has", async () => {
    const server = memoryServer([message("a"), message("b"), message("c")], { pageSize: 2 });
    const store = createStore(server);
    await loaded(store, server, important);
    expect(ids(store)).toEqual(["a", "b"]);
    // A new message arrives at the top, so the server's second page starts with "b" again.
    server.setMessages([message("new"), message("a"), message("b"), message("c")]);
    const more = store.loadMore();
    await flush();
    server.answer("page", { cursor: "2" });
    await more;
    expect(ids(store)).toEqual(["a", "b", "c"]);
    expect(store.getSnapshot().page.nextCursor).toBeUndefined();
  });

  it("ignores a page that arrives after the User switched views", async () => {
    const server = memoryServer([message("a"), message("b"), message("c"), message("f1", "fyi")], { pageSize: 2, honourAbort: false });
    const store = createStore(server);
    await loaded(store, server, important);
    const more = store.loadMore();
    await flush();
    await loaded(store, server, fyi);
    server.answer("page", { cursor: "2" });
    await more;
    expect(ids(store)).toEqual(["f1"]);
    expect(store.getSnapshot().loadingMore).toBe(false);
  });

  it("ignores a page that arrives after a newer load of the same view", async () => {
    const server = memoryServer([message("a"), message("b"), message("c")], { pageSize: 2, honourAbort: false });
    const store = createStore(server);
    await loaded(store, server, important);
    const more = store.loadMore();
    await flush();
    server.setMessages([message("a")]);
    await loaded(store, server, important);
    server.answer("page", { cursor: "2" });
    await more;
    expect(ids(store)).toEqual(["a"]);
  });
});

describe("prefetching", () => {
  it("keeps a warmed page for the next view switch", async () => {
    const server = memoryServer([message("i1"), message("f1", "fyi")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const warm = store.prefetch(fyi);
    await flush();
    server.answer("page", { key: inboxCacheKey(fyi) });
    await warm;
    expect(store.view(fyi).page?.messages.map(item => item.id)).toEqual(["f1"]);
  });

  it.each([
    ["the cache was cleared", (store: InboxProjectionStore) => store.clearCache()],
    ["a read change started", (store: InboxProjectionStore) => { store.openMessage(row(store, "i1")); }],
  ])("drops a warmed page when %s meanwhile", async (_reason, change) => {
    const server = memoryServer([message("i1"), message("f1", "fyi")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const warm = store.prefetch(fyi);
    await flush();
    change(store);
    server.answer("page", { key: inboxCacheKey(fyi) });
    await warm;
    expect(store.pages.getPage(inboxCacheKey(fyi))).toBeUndefined();
    expect(getCachedInboxPage(USER, fyi)).toBeUndefined();
  });
});

describe("refreshing exact counts", () => {
  it("ignores counts that arrive after a newer load", async () => {
    const server = memoryServer([message("i1")], { honourAbort: false });
    const store = createStore(server);
    await loaded(store, server, important);
    server.answer("counts");
    await flush();
    const refresh = store.refreshExactCounts();
    await flush();
    server.setMessages([message("i1"), message("i2")]);
    const reload = store.load();
    await flush();
    server.answer("page", { cursor: undefined });
    server.answer("navigation");
    await refresh;
    expect(store.getSnapshot().countSnapshot?.snapshot.counts.important).toBe(1);
    server.answer("page");
    await reload;
  });
});

describe("one-message commands", () => {
  it("takes an archived message out of the view at once, and puts it and the selection back when saving fails", async () => {
    const server = memoryServer([message("i1"), message("i2")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const archive = store.runMessageCommand(row(store, "i1"), "archive");
    expect(ids(store)).toEqual(["i2"]);
    expect(store.surface.log).toContain("left i1");
    server.answer("command", { key: "archive:i1" }, { error: "Could not update Inbox message." });
    await expect(archive).rejects.toThrow("Could not update Inbox message.");
    expect(ids(store)).toEqual(["i1", "i2"]);
    expect(store.surface.log).toContain("restore-selection");
  });

  it("merges the saved status, drops the cache and reloads after a save", async () => {
    const server = memoryServer([message("i1"), message("i2")]);
    const store = createStore(server, important, { statuses: ["important", "done"] });
    await loaded(store, server, important);
    const archive = store.runMessageCommand(row(store, "i1"), "archive");
    expect(ids(store)).toEqual(["i1", "i2"]);
    server.answer("command", { key: "archive:i1" });
    await archive;
    expect(row(store, "i1").workflowState).toBe("done");
    expect(store.surface.log).toContain("outside i1");
    expect(getCachedInboxPage(USER, important)).toBeUndefined();
    expect(server.waiting("page")).toHaveLength(1);
  });

  it("keeps a message that is leaving on screen until the save, when asked to wait", async () => {
    const server = memoryServer([message("i1")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const archive = store.runMessageCommand(row(store, "i1"), "archive", { waitForSave: true });
    expect(ids(store)).toEqual(["i1"]);
    server.answer("command", { key: "archive:i1" });
    await archive;
  });

  it("guards a pin against a second one, hides its realtime echo, and puts the pin back when saving fails", async () => {
    const server = memoryServer([message("i1"), message("i2")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const pin = store.runMessageCommand(row(store, "i2"), "pin");
    expect(row(store, "i2").isPinned).toBe(true);
    expect(store.getSnapshot().pendingPins.has("i2")).toBe(true);
    expect(store.ignoresRealtimeEvent("i2")).toBe(true);
    await expect(store.runMessageCommand(row(store, "i2"), "pin")).resolves.toBeUndefined();
    expect(server.waiting("command")).toHaveLength(1);
    server.answer("command", { key: "pin:i2" }, { error: "Could not pin." });
    await expect(pin).rejects.toThrow("Could not pin.");
    expect(row(store, "i2").isPinned).toBeFalsy();
    expect(store.getSnapshot().pendingPins.size).toBe(0);
    expect(store.surface.log.filter(entry => entry === "layout")).toHaveLength(2);
  });
});

describe("conversation commands", () => {
  it("reloads instead of restoring when the User left the view before the failure", async () => {
    const server = memoryServer([message("i1"), message("f1", "fyi")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const snooze = store.snoozeMessage(row(store, "i1"), "2026-12-09T08:00:00.000Z");
    expect(ids(store)).toEqual([]);
    await loaded(store, server, fyi);
    server.answer("command", { key: "snooze:i1" }, { error: "Could not update snooze." });
    await expect(snooze).rejects.toThrow();
    expect(store.surface.log).toContain("category-counts");
    expect(store.surface.log).not.toContain("restore-selection");
    expect(server.waiting("page", inboxCacheKey(fyi))).toHaveLength(1);
  });

  it("leaves a muted message in a view that shows archived mail", async () => {
    const server = memoryServer([message("i1")]);
    const store = createStore(server, important, { statuses: ["important", "done"] });
    await loaded(store, server, important);
    const mute = store.muteMessage(row(store, "i1"), "mute");
    expect(ids(store)).toEqual(["i1"]);
    server.answer("command", { key: "mute:i1" });
    await mute;
    expect(server.waiting("page")).toHaveLength(1);
  });
});

describe("bulk actions", () => {
  const named = (...messageIds: string[]) => ({ selection: { mode: "ids" as const, ids: new Set(messageIds) }, selectedCount: messageIds.length });

  it("puts every message and the selection back when the save fails, and runs one bulk action at a time", async () => {
    const server = memoryServer([message("i1"), message("i2"), message("i3")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const run = store.runBulkAction("move_done", named("i1", "i2"));
    expect(ids(store)).toEqual(["i3"]);
    expect(store.getSnapshot().bulkActionBusy).toBe("move_done");
    await store.runBulkAction("move_fyi", named("i3"));
    expect(server.waiting("bulk")).toHaveLength(1);
    server.answer("bulk", { key: "move_done" }, { error: "Bulk action failed." });
    await expect(run).rejects.toThrow("Bulk action failed.");
    expect(ids(store)).toEqual(["i1", "i2", "i3"]);
    expect(store.surface.log).toContain("restore-selection");
    expect(store.getSnapshot().bulkActionBusy).toBeNull();
  });

  it("keeps a marker only on the messages the server updated", async () => {
    const server = memoryServer([message("a"), message("b")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const run = store.runBulkAction("flag", named("a", "b"));
    expect([row(store, "a").isFlagged, row(store, "b").isFlagged]).toEqual([true, true]);
    server.answer("bulk", { key: "flag" }, { value: { updated: ["a"], skipped: ["b"], updatedCount: 1 } });
    await run;
    expect([row(store, "a").isFlagged, Boolean(row(store, "b").isFlagged)]).toEqual([true, false]);
    expect(store.surface.notices).toEqual([{ tone: "success", body: "1 email updated.", durationMs: 4000 }]);
    expect(store.surface.log).toContain("clear-selection");
  });

  it("asks before a destructive action and sends nothing when the User declines", async () => {
    const server = memoryServer([message("a")]);
    const store = createStore(server);
    await loaded(store, server, important);
    store.setHost({ ...store.surface.host, confirmDestructive: () => false });
    await store.runBulkAction("delete", named("a"));
    expect(ids(store)).toEqual(["a"]);
    expect(server.waiting("bulk")).toHaveLength(0);
  });

  it("marks a whole-query selection read on screen and sends the list's own query", async () => {
    const server = memoryServer([message("i1"), message("i2")]);
    const store = createStore(server);
    await loaded(store, server, important);
    void store.runBulkAction("mark_read", { selection: { mode: "query", excludedIds: new Set(["i2"]) }, selectedCount: 1 });
    expect([row(store, "i1").isUnread, row(store, "i2").isUnread]).toEqual([false, true]);
    await flush();
    const [request] = server.waiting("bulk", "mark_read");
    expect(request.body).toMatchObject({ selection: { mode: "query", query: normalizeInboxQuery(important), excludedMessageIds: ["i2"] } });
    expect(request.body).not.toHaveProperty("messageIds");
  });

  it("settles a failed read change back to unread and reloads", async () => {
    const server = memoryServer([message("i1")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const run = store.runBulkAction("mark_read", named("i1"));
    await flush();
    server.answer("bulk", { key: "mark_read" }, { error: "Bulk action failed." });
    await expect(run).rejects.toThrow();
    expect(row(store, "i1").isUnread).toBe(true);
    expect(server.waiting("page")).toHaveLength(1);
  });
});

describe("read changes", () => {
  it("drops a load that started before the User chose read, then reads the saved state", async () => {
    const server = memoryServer([message("i1"), message("i2")], { honourAbort: false });
    const store = createStore(server);
    await loaded(store, server, important);
    const reload = store.load();
    await flush();
    const change = store.changeReadState(row(store, "i1"), false);
    await flush();
    expect(row(store, "i1").isUnread).toBe(false);
    // The load still reports i1 unread; it was asked for before the change, so it must not win.
    server.answer("page");
    await reload;
    expect(row(store, "i1").isUnread).toBe(false);
    server.answer("bulk", { key: "mark_read" });
    await change;
    expect(store.surface.log).toContain("category-counts");
    server.answer("page");
    await flush();
    expect([row(store, "i1").isUnread, row(store, "i2").isUnread]).toEqual([false, true]);
    expect(store.readState.mutations.size).toBe(0);
  });

  it("waits for an open that is still saving before it sends the User's own choice", async () => {
    const server = memoryServer([message("i1")]);
    const store = createStore(server);
    await loaded(store, server, important);
    store.openMessage(row(store, "i1"));
    const change = store.changeReadState(row(store, "i1"), true);
    await flush();
    expect(server.waiting("bulk")).toHaveLength(0);
    server.answer("open", { key: "i1" });
    await flush();
    expect(row(store, "i1").isUnread).toBe(true);
    server.answer("bulk", { key: "mark_unread" });
    await change;
  });

  it("marks an opened message read at once, and puts it and its category badge back when saving fails", async () => {
    const server = memoryServer([message("i1")]);
    const store = createStore(server);
    await loaded(store, server, important);
    store.openMessage(row(store, "i1"));
    expect(row(store, "i1").isUnread).toBe(false);
    expect(store.ignoresRealtimeEvent("i1")).toBe(true);
    server.answer("open", { key: "i1" }, { error: "Could not mark email opened." });
    await flush();
    expect(row(store, "i1").isUnread).toBe(true);
    expect(store.ignoresRealtimeEvent("i1")).toBe(false);
    expect(store.surface.log).toEqual(expect.arrayContaining(["category-unread i1 -1", "category-unread i1 1"]));
    expect(store.surface.notices).toEqual([expect.objectContaining({ tone: "error" })]);
  });

  it("keeps an opened message listed in an unread-only view after the next load", async () => {
    const unread = normalizeInboxQuery({ workflows: ["important"], unread: true })!;
    const server = memoryServer([message("i1"), message("i2")]);
    const store = createStore(server, unread);
    await loaded(store, server, unread);
    store.openMessage(row(store, "i1"));
    server.answer("open", { key: "i1" });
    await flush();
    server.answer("page", { key: inboxCacheKey(unread) });
    await flush();
    expect(ids(store)).toEqual(["i1", "i2"]);
    expect(row(store, "i1").isUnread).toBe(false);
  });
});
