import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpTransport } from "@/lib/product-transport/http";
import {
  fenceInboxReadCaches,
  warmInboxPage,
  refreshInboxUnreadCounts,
  getCachedInboxUnreadCounts,
  setCachedInboxUnreadCounts,
  clearCachedInboxLabels,
  clearInboxCacheForUser,
  defaultInboxQuery,
  emptyInboxCounts,
  getCachedInboxLabels,
  getCachedInboxPage,
  setCachedInboxLabels,
  setCachedInboxPage,
  warmInboxLabels,
  loadInboxCategorySettings,
  fetchInboxPage,
  inboxCacheKey,
  type InboxQuery,
  type InboxPage
} from "./inbox-cache";
/** The product transport the Inbox caches read through: the HTTP adapter, so the existing request stubs still apply. */
const apis = createHttpTransport("test-owner");

const page: InboxPage = {
  messages: [],
  counts: emptyInboxCounts(),
  unreadCounts: emptyInboxCounts(),
  hasPinned: false,
  hasUnpinned: false,
  countsExact: true
};

afterEach(() => {
  clearInboxCacheForUser("user-a");
  clearInboxCacheForUser("user-b");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Inbox cache", () => {
  it("invalidates cached category counts after Inbox mutations", () => {
    setCachedInboxLabels("user-a", []);
    expect(getCachedInboxLabels("user-a")).toEqual([]);

    clearCachedInboxLabels("user-a");

    expect(getCachedInboxLabels("user-a")).toBeUndefined();
  });

  it("does not repopulate cleared user categories from an earlier request", async () => {
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    })));
    const pending = warmInboxLabels(apis, "user-a");

    clearInboxCacheForUser("user-a");
    resolveFetch(new Response(JSON.stringify({ labels: [] }), { status: 200 }));
    await pending;

    expect(getCachedInboxLabels("user-a")).toBeUndefined();
  });

  it("uses order-independent two-lane cache keys", () => {
    const first: InboxQuery = {
      ...defaultInboxQuery(),
      workflows: ["waiting", "important"],
      category: ["hollin", "urbanism"]
    };
    const second: InboxQuery = {
      ...defaultInboxQuery(),
      workflows: ["important", "waiting"],
      category: ["urbanism", "hollin"]
    };

    expect(inboxCacheKey(first)).toBe(inboxCacheKey(second));
  });

  it("serializes canonical Inbox workflow and custom-category parameters separately", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      messages: [],
      counts: emptyInboxCounts(),
      unreadCounts: emptyInboxCounts()
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await fetchInboxPage(apis, {
      ...defaultInboxQuery(),
      workflows: ["important", "waiting"],
      category: ["hollin", "urbanism"]
    }, {
      fallbackCounts: emptyInboxCounts(),
      fallbackUnreadCounts: emptyInboxCounts()
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.get("inbox")).toBe("true");
    expect(url.searchParams.getAll("workflow")).toEqual(["important", "waiting"]);
    expect(url.searchParams.getAll("category")).toEqual(["hollin", "urbanism"]);
    expect(url.searchParams.has("view")).toBe(false);
  });

  it("keeps scoped marker presence when loading a continuation without marker scans", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ messages: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchInboxPage(apis, defaultInboxQuery(), {
      cursor: "continuation",
      includeCounts: false,
      fallbackCounts: emptyInboxCounts(),
      fallbackUnreadCounts: emptyInboxCounts(),
      fallbackMarkerPresence: { hasPinned: true, hasUnpinned: true },
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.get("includeMarkerPresence")).toBe("false");
    expect(result).toMatchObject({ hasPinned: true, hasUnpinned: true });
  });

  it("retains a stale page for immediate display without leaking it to another user", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T00:00:00.000Z"));
    const query = defaultInboxQuery();
    setCachedInboxPage("user-a", query, page);

    vi.setSystemTime(new Date("2026-07-15T00:01:01.000Z"));

    expect(getCachedInboxPage("user-a", query)).toEqual(page);
    expect(getCachedInboxPage("user-b", query)).toBeUndefined();
  });

  it("does not let an older label prefetch overwrite an optimistic pin update", async () => {
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve; })));
    const unpinned = {
      id: "label-1", slug: "clients", name: "Clients", kind: "custom" as const,
      description: "", routingInstructions: "", counterexamples: "", applicationMode: "auto" as const,
      status: "active" as const, createdBy: "user" as const, isPinned: false, isHidden: false, showInUnfilteredInbox: true,
      counts: { total: 1, applied: 1, suggested: 0, dismissed: 0, inbox: 1, unread: 1, unreadViews: emptyInboxCounts(), actionableUnread: 1, done: 0, views: emptyInboxCounts() }
    };
    const warm = warmInboxLabels(apis, "user-a");
    setCachedInboxLabels("user-a", [{ ...unpinned, isPinned: true }]);
    resolveFetch(new Response(JSON.stringify({ labels: [unpinned] }), { status: 200 }));

    await expect(warm).resolves.toEqual([{ ...unpinned, isPinned: true }]);
    expect(getCachedInboxLabels("user-a")?.[0]?.isPinned).toBe(true);
  });
});

describe("Inbox read mutation cache fences", () => {
  it("does not let a pre-read warm response replace the optimistic shared page", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
    const query = defaultInboxQuery();
    const pending = warmInboxPage(apis, "user-a", query);
    fenceInboxReadCaches("user-a");
    const optimistic = { ...page, messages: [{ id: "read", isUnread: false }] as InboxPage["messages"] };
    setCachedInboxPage("user-a", query, optimistic);
    finish(Response.json({ messages: [{ id: "read", isUnread: true }], counts: emptyInboxCounts(), unreadCounts: emptyInboxCounts() }));
    await pending;
    expect(getCachedInboxPage("user-a", query)).toBe(optimistic);
  });

  it("does not let old navigation counts undo a read delta or repopulate a cleared user", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
    const pending = refreshInboxUnreadCounts(apis, "user-a");
    fenceInboxReadCaches("user-a");
    setCachedInboxUnreadCounts("user-a", { ...emptyInboxCounts(), suggestions: 1 });
    finish(Response.json({ unreadCounts: { ...emptyInboxCounts(), suggestions: 2 } }));
    await pending;
    expect(getCachedInboxUnreadCounts("user-a")?.suggestions).toBe(1);
    const beforeClear = refreshInboxUnreadCounts(apis, "user-a");
    clearInboxCacheForUser("user-a");
    finish(Response.json({ unreadCounts: emptyInboxCounts() }));
    await beforeClear;
    expect(getCachedInboxUnreadCounts("user-a")).toBeUndefined();
  });
});

it("joins a matching filter prefetch and uses the foreground count snapshot", async () => {
  let release!: (response: Response) => void;
  const fetchMock = vi.fn(() => new Promise<Response>(resolve => { release = resolve; }));
  vi.stubGlobal("fetch", fetchMock);
  const query = { ...defaultInboxQuery(["important"]), category: ["course"] };
  const prefetch = warmInboxPage(apis, "user-a", query, { includeCounts: false });
  const counts = { ...emptyInboxCounts(), important: 5 };
  const foreground = fetchInboxPage(apis, query, {
    prefetchUserId: "user-a",
    fallbackCounts: counts,
    fallbackUnreadCounts: counts,
    fallbackCountsExact: true,
    includeCounts: false,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  release(Response.json({ messages: [], hasPinned: true, nextCursor: "next" }));
  await prefetch;
  await expect(foreground).resolves.toMatchObject({ counts, unreadCounts: counts, countsExact: true, hasPinned: true, nextCursor: "next" });
});

it("uses the lightweight category settings endpoint and preserves hidden-category filtering", async () => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ labels: [
    { id: "visible", isHidden: false, showInUnfilteredInbox: false },
    { id: "hidden", isHidden: true },
  ] }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await loadInboxCategorySettings(apis, "user-a")).toEqual([
    { id: "visible", isHidden: false, showInUnfilteredInbox: false },
  ]);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/email/labels?view=inbox-settings");
});
it("shares and caches count-free category settings without confusing them with label counts", async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  const first = loadInboxCategorySettings(apis, "user-a");
  const second = loadInboxCategorySettings(apis, "user-a");
  expect(fetcher).toHaveBeenCalledTimes(1);
  finish(Response.json({ labels: [] }));
  await Promise.all([first, second]);
  await loadInboxCategorySettings(apis, "user-a");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(getCachedInboxLabels("user-a")).toBeUndefined();
  clearCachedInboxLabels("user-a");
  const refreshed = loadInboxCategorySettings(apis, "user-a");
  expect(fetcher).toHaveBeenCalledTimes(2);
  finish(Response.json({ labels: [] }));
  await refreshed;
});
it("isolates category settings and fences late requests after invalidation", async () => {
  const completions: Array<(response: Response) => void> = [];
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { completions.push(resolve); }));
  vi.stubGlobal("fetch", fetcher);
  const old = loadInboxCategorySettings(apis, "user-a");
  const other = loadInboxCategorySettings(apis, "user-b");
  expect(fetcher).toHaveBeenCalledTimes(2);
  clearInboxCacheForUser("user-a");
  completions[0](Response.json({ labels: [] }));
  completions[1](Response.json({ labels: [] }));
  await Promise.all([old, other]);
  await loadInboxCategorySettings(apis, "user-b");
  const fresh = loadInboxCategorySettings(apis, "user-a");
  expect(fetcher).toHaveBeenCalledTimes(3);
  completions[2](Response.json({ labels: [] }));
  await fresh;
});