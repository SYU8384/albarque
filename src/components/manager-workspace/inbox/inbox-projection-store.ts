import { inboxAccountIds } from "@/lib/inbox-query";
import type { InboxMessageListResponse, InboxViewCounts, RoutedEmailMessage } from "@/lib/types";
import {
  clearCachedInboxLabels, clearInboxCacheForUser, emptyInboxCounts, fenceInboxReadCaches, fetchInboxPage,
  getCachedInboxCountSnapshot, getCachedInboxPage, getCachedInboxUnreadCounts,
  inboxCacheKey, inboxCountScopeKey, refreshInboxUnreadCounts, setCachedInboxCountSnapshot,
  setCachedInboxUnreadCounts, warmInboxPage, type InboxCountSnapshot, type InboxPage, type InboxQuery, type InboxReadApis,
} from "../inbox-cache";
import { InboxReadState } from "../inbox-read-state";
import { buildFallbackInboxPage } from "./inbox-fallback-projection";
import { inboxWorkflowViews } from "./inbox-format";
import { InboxPageStore } from "./inbox-page-store";

/**
 * The Inbox projection: the pages, counts and read state a mounted Inbox shows, and the requests that
 * keep them current. It has no React in it. A hook subscribes to it; the route surface renders what it
 * publishes and calls load, loadMore, prefetch and applyCommand.
 *
 * Every response, whichever path asked for it, is accepted by one rule, `isCurrentInboxResponse`.
 */

/**
 * What the store reads through: the list and count operations of the product transport, which is
 * HTTP in the app. Tests pass an in-memory adapter.
 */
export type InboxProjectionTransport = InboxReadApis;

export type InboxStartupPage = { key: string; payload: InboxMessageListResponse } | undefined;

type CountSnapshotState = { scope: string; snapshot: InboxCountSnapshot } | null;

export type InboxProjectionState = {
  page: InboxPage;
  /** The query the page belongs to. */
  pageKey: string;
  firstLoadComplete: boolean;
  hasRemoteData: boolean;
  loading: boolean;
  loadingMore: boolean;
  loadMoreError: string | null;
  error: string | null;
  countError: boolean;
  liveUpdateNotice: boolean;
  countSnapshot: CountSnapshotState;
};

/** What a request knew when it started. Fields it leaves out are not checked. */
export type InboxRequestTicket = {
  readRevision: number;
  /** The foreground load it belongs to; a later load or a cancel makes it stale. */
  generation?: number;
  /** The query whose page it writes; switching to another query makes it stale. */
  queryKey?: string;
  /** The cache it writes to; clearing the cache makes it stale. */
  cacheEpoch?: number;
  signal?: AbortSignal;
  /** A newer read of the same query was asked for while this one ran. */
  superseded?: boolean;
};

export type InboxProjectionClock = {
  alive: boolean;
  generation: number;
  activeQueryKey: string;
  readRevision: number;
  cacheEpoch: number;
};

/** The one stale-response rule, for loads, more pages, prefetches and count refreshes alike. */
export function isCurrentInboxResponse(ticket: InboxRequestTicket, clock: InboxProjectionClock) {
  return clock.alive && !ticket.signal?.aborted && !ticket.superseded &&
    ticket.readRevision === clock.readRevision &&
    (ticket.generation === undefined || ticket.generation === clock.generation) &&
    (ticket.queryKey === undefined || ticket.queryKey === clock.activeQueryKey) &&
    (ticket.cacheEpoch === undefined || ticket.cacheEpoch === clock.cacheEpoch);
}

/** Adds the next page, skipping messages the list already has. */
export function mergeInboxPage(current: InboxPage, next: InboxPage): InboxPage {
  const seen = new Set(current.messages.map((message) => message.id));
  return {
    ...current,
    messages: [...current.messages, ...next.messages.filter((message) => !seen.has(message.id))],
    hasPinned: next.hasPinned,
    hasUnpinned: next.hasUnpinned,
    nextCursor: next.nextCursor,
  };
}

function inboxQueryHasCountFilters(query: InboxQuery) {
  return query.category.length > 0 || Boolean(query.accountId || query.accountIds?.length) ||
    query.flag !== "all" || query.flagged || query.priority !== "all" || Boolean(query.q);
}

function inboxCountsChanged(previous: InboxViewCounts, next: InboxViewCounts) {
  return inboxWorkflowViews.some((view) => previous[view.id] !== next[view.id]);
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

function moveUnreadCounts(base: InboxViewCounts, after: InboxViewCounts, before: InboxViewCounts) {
  const unreadCounts = { ...base };
  for (const workflow of inboxWorkflowViews) {
    unreadCounts[workflow.id] = Math.max(0, unreadCounts[workflow.id] + after[workflow.id] - before[workflow.id]);
  }
  return unreadCounts;
}

export type InboxProjectionOptions = {
  userId: string;
  transport: InboxProjectionTransport;
  initialQuery: InboxQuery;
  /** Workspace mail shown until the first page arrives, or when it fails. */
  fallbackMessages: RoutedEmailMessage[];
  mailSetupReady: boolean;
  /** Background refreshes are skipped while the page is hidden. */
  isHidden?: () => boolean;
};

/** When the surface allows a load to start at all. */
export type InboxLoadGates = { active: boolean; readerOpen: boolean; preferencesReady: boolean };

export type InboxProjectionEvents = {
  /** A page of rows arrived for the active query. */
  rowsLoaded?: () => void;
  /** A load failed with a message the User has not been told about yet. */
  error?: (message: string) => void;
};

type LoadOptions = { background?: boolean; passive?: boolean };

export class InboxProjectionStore {
  readonly userId: string;
  readonly readState = new InboxReadState();
  /** The page fan-out: active page, the query-keyed cache and the module cache. */
  readonly pages: InboxPageStore;
  /** A ref-shaped view of the active page, for code that reads it outside a render. */
  readonly pageRef: { readonly current: InboxPage };
  readonly activeQueryRef: { current: InboxQuery };
  /** The foreground load still running, or null. Ref-shaped for the same reason. */
  readonly foregroundLoading = { current: null as number | null };

  private state: InboxProjectionState;
  private readonly listeners = new Set<() => void>();
  private readonly transport: InboxProjectionTransport;
  private readonly isHidden: () => boolean;
  private activeQuery: InboxQuery;
  private gates: InboxLoadGates = { active: false, readerOpen: false, preferencesReady: false };
  private fallbackMessages: RoutedEmailMessage[];
  private events: InboxProjectionEvents = {};
  private generation = 0;
  private cacheEpoch = 0;
  private runningLoad: { ticket: InboxRequestTicket; key: string; revision: number } | null = null;
  private refreshQueued = false;
  private loadController: AbortController | null = null;
  private loadMoreController: AbortController | null = null;
  private readonly prefetching = new Set<string>();
  private exactCountScope: string | null;
  private pendingExternalRefresh = false;
  private startupPage: InboxStartupPage = undefined;
  private lastNotifiedError: string | null = null;

  constructor(options: InboxProjectionOptions) {
    const { userId, initialQuery, mailSetupReady } = options;
    this.userId = userId;
    this.transport = options.transport;
    this.isHidden = options.isHidden ?? (() => typeof document !== "undefined" && document.visibilityState === "hidden");
    this.activeQuery = initialQuery;
    this.fallbackMessages = options.fallbackMessages;
    const store = this;
    this.pageRef = { get current() { return store.state.page; } };
    this.activeQueryRef = { get current() { return store.activeQuery; }, set current(query) { store.activeQuery = query; } };
    const cachedPage = getCachedInboxPage(userId, initialQuery);
    const cachedCounts = getCachedInboxCountSnapshot(userId, initialQuery);
    const countScope = inboxCountScopeKey(userId, initialQuery);
    this.exactCountScope = cachedCounts ? countScope : null;
    this.state = {
      page: cachedPage ?? this.fallbackPage(initialQuery),
      pageKey: inboxCacheKey(initialQuery),
      firstLoadComplete: !mailSetupReady || Boolean(cachedPage && (cachedPage.countsExact || cachedPage.messages.length > 0)),
      hasRemoteData: Boolean(cachedPage),
      loading: false,
      loadingMore: false,
      loadMoreError: null,
      error: null,
      countError: false,
      liveUpdateNotice: false,
      countSnapshot: cachedCounts ? { scope: countScope, snapshot: cachedCounts } : null,
    };
    this.pages = new InboxPageStore({
      userId,
      getActiveQuery: () => this.activeQuery,
      getActivePage: () => this.state.page,
      commitActivePage: (next) => this.commitPage(typeof next === "function" ? next(this.state.page) : next),
    });
  }

  // Subscription.

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.state;

  private set(patch: Partial<InboxProjectionState>) {
    // Like React state, a value that did not change publishes nothing and renders nothing.
    const keys = Object.keys(patch) as Array<keyof InboxProjectionState>;
    if (keys.every(key => Object.is(this.state[key], patch[key]))) return;
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  private commitPage(page: InboxPage) {
    if (page !== this.state.page) this.set({ page });
  }

  private commitCountSnapshot(countSnapshot: CountSnapshotState) {
    this.set({ countSnapshot });
  }

  // Inputs the surface owns. They change during render and do not notify.

  setActiveQuery(query: InboxQuery) {
    this.activeQuery = query;
  }

  setGates(gates: InboxLoadGates) {
    this.gates = gates;
  }

  setFallbackMessages(messages: RoutedEmailMessage[]) {
    this.fallbackMessages = messages;
  }

  setEvents(events: InboxProjectionEvents) {
    this.events = events;
  }

  /** Starts accepting responses; the returned function stops it and cancels every request. */
  attach() {
    this.readState.active = true;
    return () => {
      this.readState.active = false;
      this.runningLoad = null;
      this.refreshQueued = false;
      this.loadController?.abort();
      this.loadMoreController?.abort();
      this.loadMoreController = null;
    };
  }

  private clock(): InboxProjectionClock {
    return {
      alive: this.readState.active,
      generation: this.generation,
      activeQueryKey: inboxCacheKey(this.activeQuery),
      readRevision: this.readState.revision,
      cacheEpoch: this.cacheEpoch,
    };
  }

  private isCurrent(ticket: InboxRequestTicket) {
    return isCurrentInboxResponse(ticket, this.clock());
  }

  private fallbackPage(query: InboxQuery) {
    return buildFallbackInboxPage(this.fallbackMessages, query.workflows, query.category, inboxAccountIds(query));
  }

  // What the surface shows for a query.

  /** The page and counts for `query`: the loaded page when it matches, else whatever the caches hold. */
  view(query: InboxQuery, state = this.state) {
    const key = inboxCacheKey(query);
    const scope = inboxCountScopeKey(this.userId, query);
    const page = state.pageKey === key ? state.page : (this.pages.getPage(key) ?? getCachedInboxPage(this.userId, query) ?? null);
    const counts = state.countSnapshot?.scope === scope
      ? state.countSnapshot.snapshot
      : getCachedInboxCountSnapshot(this.userId, query) ?? null;
    return { page, unreadCounts: counts?.unreadCounts ?? null, counts: counts?.counts ?? null };
  }

  setLiveUpdateNotice(value: boolean) {
    if (this.state.liveUpdateNotice !== value) this.set({ liveUpdateNotice: value });
  }

  noteExternalMessageChange() {
    this.pendingExternalRefresh = true;
  }

  // Cancelling and clearing.

  cancelPagination() {
    this.loadMoreController?.abort();
    this.loadMoreController = null;
    if (this.state.loadingMore || this.state.loadMoreError !== null) this.set({ loadingMore: false, loadMoreError: null });
  }

  /** Stops every request; anything already sent is ignored when it comes back. */
  cancelRequests() {
    this.loadController?.abort();
    this.generation++;
    this.runningLoad = null;
    this.refreshQueued = false;
    this.foregroundLoading.current = null;
    if (this.state.loading) this.set({ loading: false });
    this.cancelPagination();
  }

  clearCache() {
    this.pages.clearPages();
    this.cancelPagination();
    this.cacheEpoch++;
    this.commitCountSnapshot(null);
    this.exactCountScope = null;
    clearInboxCacheForUser(this.userId);
  }

  /** The Inbox came back into view: drop rows and counts, but keep the navigation badge. */
  resume() {
    const unreadCounts = getCachedInboxUnreadCounts(this.userId);
    this.clearCache();
    if (unreadCounts) setCachedInboxUnreadCounts(this.userId, unreadCounts);
    clearCachedInboxLabels(this.userId);
  }

  fenceReadCaches() {
    fenceInboxReadCaches(this.userId);
  }

  publishNavigationCounts(counts: InboxViewCounts) {
    setCachedInboxUnreadCounts(this.userId, counts);
  }

  refreshNavigationCounts() {
    return refreshInboxUnreadCounts(this.transport, this.userId);
  }

  /** The startup request may carry the first page; show it at once if it is for this query. */
  acceptStartupPage(query: InboxQuery, firstPage: InboxStartupPage) {
    this.startupPage = firstPage;
    const key = inboxCacheKey(query);
    if (firstPage?.key !== key || !firstPage.payload.messages) return;
    const payload = firstPage.payload;
    // The normal load still owns counts, cache writes and refresh reconciliation.
    const counts = getCachedInboxCountSnapshot(this.userId, query);
    const page = this.readState.reconcile(this.pages.applyDraftOverrides({
      ...payload,
      messages: payload.messages,
      counts: counts?.counts ?? emptyInboxCounts(),
      unreadCounts: counts?.unreadCounts ?? emptyInboxCounts(),
      countsExact: Boolean(counts),
      hasPinned: payload.hasPinned ?? false,
      hasUnpinned: payload.hasUnpinned ?? false,
    }));
    this.set({ page, pageKey: key, hasRemoteData: true });
  }

  retry() {
    this.lastNotifiedError = null;
    void this.load();
  }

  // Loading.

  /** Loads the active query: cached rows first if there are any, then fresh rows and exact counts. */
  async load({ background = false, passive = false }: LoadOptions = {}) {
    const { active, readerOpen, preferencesReady } = this.gates;
    if (!active || readerOpen || !preferencesReady) return;
    if (background && this.isHidden()) return;
    const query = this.activeQuery;
    const key = inboxCacheKey(query);
    const running = this.runningLoad;
    if (background && running?.key === key && running.revision === this.readState.revision) {
      // A timer carries no new evidence. Source/action changes require one
      // later read so a pre-change snapshot cannot satisfy the refresh.
      if (!passive) {
        this.refreshQueued = true;
        running.ticket.superseded = true;
      }
      return;
    }
    this.refreshQueued = false;
    this.cancelPagination();

    const { readState, userId } = this;
    const countScope = inboxCountScopeKey(userId, query);
    const cachedPage = this.pages.getPage(key) ?? getCachedInboxPage(userId, query);
    const currentCounts = this.state.countSnapshot?.scope === countScope
      ? this.state.countSnapshot.snapshot
      : getCachedInboxCountSnapshot(userId, query);
    if (currentCounts && this.state.countSnapshot?.scope !== countScope) {
      this.commitCountSnapshot({ scope: countScope, snapshot: currentCounts });
    }
    const cached = cachedPage && currentCounts
      ? { ...cachedPage, counts: currentCounts.counts, unreadCounts: currentCounts.unreadCounts, countsExact: true }
      : cachedPage;
    if (cached) {
      if (cached !== cachedPage) this.pages.cachePage(query, cached);
      else this.pages.rememberPage(key, cached);
      if (currentCounts) {
        this.exactCountScope = countScope;
        if (!inboxQueryHasCountFilters(query)) setCachedInboxUnreadCounts(userId, currentCounts.unreadCounts);
      }
      this.set({ page: readState.reconcile(this.pages.applyDraftOverrides(cached)), pageKey: key, hasRemoteData: true });
    }
    // Unread changes the same state represented by workflow badges. Reuse a
    // snapshot for workflow-only navigation, but refresh it for this filter
    // so the badge and the current unread list cannot diverge.
    const canReuseExactCounts = Boolean(currentCounts) && !query.unread && !readState.needsExactCounts;
    this.loadController?.abort();
    const controller = new AbortController();
    this.loadController = controller;
    const requestId = ++this.generation;
    const readRevision = readState.revision;
    const ticket: InboxRequestTicket = { generation: requestId, queryKey: key, readRevision, signal: controller.signal };
    this.runningLoad = { ticket, key, revision: readRevision };
    if (!background) this.foregroundLoading.current = requestId;
    this.set({ ...(background ? {} : { loading: true }), error: null, countError: false });

    let receivedCounts = false;
    const loadCounts = () => {
      if (canReuseExactCounts || !this.isCurrent(ticket)) return;
      void this.transport.mailInbox.getInboxCountSnapshot(query, controller.signal).then((snapshot) => {
        if (!this.isCurrent(ticket)) return;
        receivedCounts = true;
        if (this.pendingExternalRefresh) {
          this.pendingExternalRefresh = false;
          if (inboxCountsChanged(currentCounts?.counts ?? this.state.page.counts, snapshot.counts) ||
              inboxCountsChanged(currentCounts?.unreadCounts ?? this.state.page.unreadCounts, snapshot.unreadCounts)) {
            this.setLiveUpdateNotice(true);
          }
        }
        if (readState.mutations.size === 0) readState.needsExactCounts = false;
        this.exactCountScope = countScope;
        setCachedInboxCountSnapshot(userId, query, snapshot);
        this.commitCountSnapshot({ scope: countScope, snapshot });
        if (!inboxQueryHasCountFilters(query)) setCachedInboxUnreadCounts(userId, snapshot.unreadCounts);
        // Merge only counts into the latest rows. Never replace them with a captured page.
        const page = this.pages.getPage(key);
        if (page) {
          const counted = { ...page, ...snapshot, countsExact: true };
          this.pages.cachePage(query, counted);
          this.commitPage(counted);
        }
      }).catch((error) => {
        if (this.isCurrent(ticket) && !isAbortError(error)) this.set({ countError: true });
      });
    };
    try {
      const startupPage = this.startupPage;
      this.startupPage = undefined;
      const startupPayload = startupPage?.key === key ? startupPage.payload : undefined;
      const fallbackCounts = currentCounts?.counts ?? cached?.counts ?? this.state.page.counts;
      const fallbackUnreadCounts = currentCounts?.unreadCounts ?? cached?.unreadCounts ?? this.state.page.unreadCounts;
      const firstPage = startupPayload?.messages ? {
        ...startupPayload,
        messages: startupPayload.messages,
        counts: fallbackCounts,
        unreadCounts: fallbackUnreadCounts,
        countsExact: canReuseExactCounts,
        hasPinned: startupPayload.hasPinned ?? false,
        hasUnpinned: startupPayload.hasUnpinned ?? false,
      } : fetchInboxPage(this.transport, query, {
        prefetchUserId: cached ? undefined : userId,
        fallbackCounts,
        fallbackUnreadCounts,
        fallbackCountsExact: canReuseExactCounts,
        includeCounts: false,
        signal: controller.signal,
      });
      // Give cold row requests priority. Cached rows can show while badges refresh.
      if (cached) loadCounts();
      let fresh = this.pages.applyDraftOverrides(await firstPage);
      if (!this.isCurrent(ticket)) return;
      // A bundle may have finished before the rows. Reuse it without waiting.
      const resolved = this.state.countSnapshot;
      if (resolved?.scope === countScope && (canReuseExactCounts || receivedCounts)) {
        fresh = { ...fresh, ...resolved.snapshot, countsExact: true };
      }
      fresh = readState.reconcile(fresh, false, readRevision);
      if (query.unread) fresh = readState.keepOpenedRows(this.state.page, fresh, key);
      if (fresh.countsExact && readState.mutations.size === 0) readState.needsExactCounts = false;
      this.lastNotifiedError = null;
      this.pages.cachePage(query, fresh);
      this.set({ page: fresh, pageKey: key, hasRemoteData: true });
      this.events.rowsLoaded?.();
    } catch (error) {
      if (isAbortError(error) || !this.isCurrent(ticket)) return;
      const message = error instanceof Error ? error.message : String(error);
      this.set({ error: message });
      if (this.lastNotifiedError !== message) {
        this.lastNotifiedError = message;
        this.events.error?.(message);
      }
      if (!cached) this.set({ page: this.fallbackPage(query), pageKey: key, hasRemoteData: false });
    } finally {
      if (!cached) loadCounts();
      if (this.runningLoad?.ticket === ticket) this.runningLoad = null;
      if (readState.active && this.generation === requestId) {
        const patch: Partial<InboxProjectionState> = { firstLoadComplete: true };
        if (this.foregroundLoading.current === requestId) {
          this.foregroundLoading.current = null;
          patch.loading = false;
        }
        if (!this.state.firstLoadComplete || patch.loading !== undefined) this.set(patch);
        if (this.refreshQueued && !controller.signal.aborted) void this.load({ background: true });
      }
    }
  }

  /** Loads the next page of the active query and adds the messages the list does not have yet. */
  async loadMore() {
    const current = this.state.page;
    const cursor = current.nextCursor;
    const query = this.activeQuery;
    const key = inboxCacheKey(query);
    if (!cursor || this.state.pageKey !== key || this.loadMoreController) return;
    const readRevision = this.readState.revision;
    const controller = new AbortController();
    this.loadMoreController = controller;
    const ticket: InboxRequestTicket = { generation: this.generation, queryKey: key, readRevision, signal: controller.signal };
    this.set({ loadingMore: true, loadMoreError: null });
    try {
      let nextPage = this.pages.applyDraftOverrides(await fetchInboxPage(this.transport, query, {
        cursor,
        fallbackCounts: current.counts,
        fallbackUnreadCounts: current.unreadCounts,
        fallbackCountsExact: current.countsExact,
        fallbackMarkerPresence: current,
        includeCounts: false,
        signal: controller.signal,
      }));
      if (!this.isCurrent(ticket)) return;
      nextPage = this.readState.reconcile(nextPage, false, readRevision);
      const merged = mergeInboxPage(this.state.page, nextPage);
      this.pages.cachePage(query, merged);
      this.commitPage(merged);
    } catch (error) {
      if (this.isCurrent(ticket) && !isAbortError(error)) {
        this.set({ loadMoreError: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      if (this.loadMoreController === controller) {
        this.loadMoreController = null;
        this.set({ loadingMore: false });
      }
    }
  }

  /** Warms the first page of another query so switching to it shows rows at once. */
  async prefetch(query: InboxQuery) {
    const key = inboxCacheKey(query);
    if (this.pages.getPage(key) || getCachedInboxPage(this.userId, query) || this.prefetching.size > 0) return;
    this.prefetching.add(key);
    const ticket: InboxRequestTicket = { readRevision: this.readState.revision, cacheEpoch: this.cacheEpoch };
    try {
      const countScope = inboxCountScopeKey(this.userId, query);
      const page = this.state.page;
      let warmed = this.pages.applyDraftOverrides(await warmInboxPage(this.transport, this.userId, query, {
        fallbackCounts: page.counts,
        fallbackUnreadCounts: page.unreadCounts,
        fallbackCountsExact: this.exactCountScope === countScope && page.countsExact === true,
        includeCounts: false,
      }));
      if (!this.isCurrent(ticket)) return;
      warmed = this.readState.reconcile(warmed, false, ticket.readRevision);
      if (!this.pages.getPage(key)) this.pages.cachePage(query, warmed);
    } catch {
      // Prefetch is opportunistic; foreground loading owns user-visible errors.
    } finally {
      this.prefetching.delete(key);
    }
  }

  /** Brings exact counts up to date after a change, keeping every page that is loaded. */
  async refreshExactCounts() {
    const current = this.state.page;
    const query = this.activeQuery;
    const key = inboxCacheKey(query);
    if (this.state.pageKey !== key) return;
    const ticket: InboxRequestTicket = { generation: this.generation, queryKey: key, readRevision: this.readState.revision };
    const [rawFirstPage, navigationUnreadCounts] = await Promise.all([
      fetchInboxPage(this.transport, query, {
        fallbackCounts: current.counts,
        fallbackUnreadCounts: current.unreadCounts,
        fallbackCountsExact: current.countsExact,
        includeCounts: true,
      }),
      refreshInboxUnreadCounts(this.transport, this.userId),
    ]);
    if (!this.isCurrent(ticket)) return;
    const firstPage = this.readState.reconcile(rawFirstPage, true, ticket.readRevision);
    const snapshot = { counts: firstPage.counts, unreadCounts: firstPage.unreadCounts };
    const merged = { ...this.readState.reconcile(this.state.page), ...snapshot, countsExact: true };
    setCachedInboxCountSnapshot(this.userId, query, snapshot);
    this.commitCountSnapshot({ scope: inboxCountScopeKey(this.userId, query), snapshot });
    this.commitPage(merged);
    this.pages.cachePage(query, merged);
    setCachedInboxUnreadCounts(this.userId, moveUnreadCounts(navigationUnreadCounts, firstPage.unreadCounts, rawFirstPage.unreadCounts));
  }

  /** Applies the read changes in flight to every page, and moves the badges by the same amount. */
  reconcileReadState() {
    const current = this.state.page;
    const next = this.readState.reconcile(current);
    this.commitPage(next);
    this.pages.reconcileCachedPages((page) => this.readState.reconcile(page));
    const navigationCounts = getCachedInboxUnreadCounts(this.userId);
    if (navigationCounts) {
      setCachedInboxUnreadCounts(this.userId, moveUnreadCounts(navigationCounts, next.unreadCounts, current.unreadCounts));
    }
    // Update only the active scope's delta; never restore an old count bundle.
    const counted = this.state.countSnapshot;
    if (counted) {
      const unreadCounts = moveUnreadCounts(counted.snapshot.unreadCounts, next.unreadCounts, current.unreadCounts);
      this.commitCountSnapshot({ ...counted, snapshot: { ...counted.snapshot, unreadCounts } });
    }
  }

  // Commands.

  /**
   * Shows a change at once, sends it, and puts every page back if sending fails. When the User has
   * moved to another view meanwhile, the pages are reloaded instead, since the saved copy is stale.
   * After a successful send the cache is dropped and the view reloads in the background, unless
   * `reload` is false. `rollback` runs after the pages are put back, for state the surface owns.
   */
  async applyCommand<T>(command: {
    optimistic?: () => void;
    send: () => Promise<T>;
    reload?: boolean;
    rollback?: (restored: boolean) => void;
  }): Promise<T> {
    const snapshot = command.optimistic ? this.pages.snapshot() : null;
    command.optimistic?.();
    try {
      const saved = await command.send();
      if (command.reload !== false) {
        this.clearCache();
        void this.load({ background: true });
      }
      return saved;
    } catch (error) {
      if (snapshot && this.readState.active) {
        const restored = this.pages.restore(snapshot);
        if (!restored) void this.load({ background: true });
        command.rollback?.(restored);
      }
      throw error;
    }
  }
}
