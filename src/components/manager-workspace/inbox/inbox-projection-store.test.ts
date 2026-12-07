import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeInboxQuery, parseInboxQueryParams, storedInboxWorkflows, type InboxQuery } from "@/lib/inbox-query";
import type { InboxMessageListItem } from "@/lib/types";
import { clearInboxCacheForUser, emptyInboxCounts, getCachedInboxPage, inboxCacheKey } from "../inbox-cache";
import { InboxProjectionStore, isCurrentInboxResponse, type InboxProjectionTransport } from "./inbox-projection-store";

const USER = "projection-store-user";
const important = normalizeInboxQuery({ workflows: ["important"] })!;
const fyi = normalizeInboxQuery({ workflows: ["fyi"] })!;

function message(id: string, workflowState: InboxMessageListItem["workflowState"] = "important", overrides: Partial<InboxMessageListItem> = {}) {
  return { id, sender: "s@example.com", subject: id, receivedAt: "2026-10-01T00:00:00.000Z", workflowState, isUnread: true, ...overrides } as InboxMessageListItem;
}

type Pending = { kind: "page" | "counts" | "navigation"; key: string; cursor?: string; respond(): void; fail(message: string): void };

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
  function defer<T>(entry: Pick<Pending, "kind" | "key" | "cursor">, answer: () => T, signal?: AbortSignal | null) {
    return new Promise<T>((resolve, reject) => {
      pending.push({ ...entry, respond: () => resolve(answer()), fail: text => reject(new Error(text)) });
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
    },
    mailInbox: {
      getInboxCountSnapshot: (query, signal) => defer({ kind: "counts", key: inboxCacheKey(query) }, counts, signal),
      getInboxUnreadCounts: () => defer({ kind: "navigation", key: "" }, () => counts().unreadCounts),
    },
  };
  /** Answers the oldest waiting request that matches, or fails it with `error`. */
  function answer(kind: Pending["kind"], match: Partial<Pick<Pending, "key" | "cursor">> = {}, error?: string) {
    const index = pending.findIndex(entry => entry.kind === kind &&
      (match.key === undefined || entry.key === match.key) && (!("cursor" in match) || entry.cursor === match.cursor));
    if (index === -1) throw new Error(`No waiting ${kind} request`);
    const [entry] = pending.splice(index, 1);
    if (error) entry.fail(error);
    else entry.respond();
  }
  return { transport, pending, answer, setMessages(next: InboxMessageListItem[]) { messages = next; } };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const ids = (store: InboxProjectionStore) => store.getSnapshot().page.messages.map(item => item.id);

function createStore(server: ReturnType<typeof memoryServer>, query = important) {
  const store = new InboxProjectionStore({
    userId: USER, transport: server.transport, initialQuery: query, fallbackMessages: [], mailSetupReady: true, isHidden: () => false,
  });
  store.setGates({ active: true, readerOpen: false, preferencesReady: true });
  store.attach();
  return store;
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
    store.readState.begin(store.getSnapshot().page.messages[0], false);
    store.reconcileReadState();
    expect(store.getSnapshot().page.messages[0].isUnread).toBe(false);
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
      server.answer("page", {}, "Could not load Inbox.");
      await load;
    }
    expect(errors).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().error).toBe("Could not load Inbox.");
    store.retry();
    await flush();
    server.answer("page", {}, "Could not load Inbox.");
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
    ["a read change started", (store: InboxProjectionStore) => { store.readState.begin(message("x"), false); store.fenceReadCaches(); }],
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

describe("commands", () => {
  it("shows a change at once and puts it back when saving fails", async () => {
    const server = memoryServer([message("i1"), message("i2")]);
    const store = createStore(server);
    await loaded(store, server, important);
    const rollback = vi.fn();
    const command = store.applyCommand({
      optimistic: () => store.pages.removeMessages(["i1"]),
      send: () => Promise.reject(new Error("Could not archive.")),
      rollback,
    });
    expect(ids(store)).toEqual(["i2"]);
    await expect(command).rejects.toThrow("Could not archive.");
    expect(ids(store)).toEqual(["i1", "i2"]);
    expect(rollback).toHaveBeenCalledWith(true);
  });

  it("reloads instead of restoring when the User left the view before the failure", async () => {
    const server = memoryServer([message("i1"), message("f1", "fyi")]);
    const store = createStore(server);
    await loaded(store, server, important);
    let fail: (error: Error) => void = () => undefined;
    const rollback = vi.fn();
    const command = store.applyCommand({
      optimistic: () => store.pages.removeMessages(["i1"]),
      send: () => new Promise((_resolve, reject) => { fail = reject; }),
      rollback,
    });
    await loaded(store, server, fyi);
    fail(new Error("Could not archive."));
    await expect(command).rejects.toThrow();
    expect(rollback).toHaveBeenCalledWith(false);
    expect(server.pending.some(entry => entry.kind === "page" && entry.key === inboxCacheKey(fyi))).toBe(true);
  });

  it("drops the cache and reloads in the background after a save", async () => {
    const server = memoryServer([message("i1")]);
    const store = createStore(server);
    await loaded(store, server, important);
    await store.applyCommand({ send: async () => "saved" });
    expect(getCachedInboxPage(USER, important)).toBeUndefined();
    expect(server.pending.filter(entry => entry.kind === "page")).toHaveLength(1);
  });
});
