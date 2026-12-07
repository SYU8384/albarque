"use client";

import { useProductTransport } from "@/lib/product-transport/context";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inboxAccountIds } from "@/lib/inbox-query";
import type { InboxViewCounts, RoutedEmailMessage } from "@/lib/types";
import type { useToast } from "@/components/primitives/Toast";
import {
  clearCachedInboxLabels, clearInboxCacheForUser, emptyInboxCounts, fenceInboxReadCaches, fetchInboxPage,
  getCachedInboxCountSnapshot, getCachedInboxPage, getCachedInboxUnreadCounts,
  inboxCacheKey, inboxCountScopeKey, refreshInboxUnreadCounts, setCachedInboxCountSnapshot,
  setCachedInboxUnreadCounts, warmInboxPage, type InboxPage, type InboxQuery,
} from "./inbox-cache";
import { InboxReadState } from "./inbox-read-state";
import { buildFallbackInboxPage } from "./inbox/inbox-fallback-projection";
import { inboxWorkflowViews } from "./inbox/inbox-format";
import { InboxPageStore } from "./inbox/inbox-page-store";
import type { takeInboxPreferences } from "./inbox/inbox-startup";

type InboxStartupPage = Awaited<ReturnType<typeof takeInboxPreferences>["result"]>["firstPage"];

type InboxProjectionOptions = {
  userId: string;
  active: boolean;
  readerMessageId: string | undefined | null;
  inboxPreferencesReady: boolean;
  mailSetupReady: boolean;
  initialInboxQuery: InboxQuery;
  activeInboxQuery: InboxQuery;
  emailMessages: RoutedEmailMessage[];
  onRowsLoaded: () => void;
  toast: ReturnType<typeof useToast>["toast"];
};

function inboxQueryHasCountFilters(query: InboxQuery) {
  return (
    query.category.length > 0 ||
    Boolean(query.accountId || query.accountIds?.length) ||
    query.flag !== "all" ||
    query.flagged ||
    query.priority !== "all" ||
    Boolean(query.q)
  );
}

function inboxCountsChanged(previous: InboxViewCounts, next: InboxViewCounts) {
  return inboxWorkflowViews.some((view) => previous[view.id] !== next[view.id]);
}


function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

/** Pure projection transitions used by the Inbox surface and its tests. */
export function mergeInboxPage(current: InboxPage, next: InboxPage): InboxPage {
  const seen = new Set(current.messages.map((message) => message.id));
  return {
    ...current,
    messages: [...current.messages, ...next.messages.filter((message) => !seen.has(message.id))],
    hasPinned: next.hasPinned,
    hasUnpinned: next.hasUnpinned,
    nextCursor: next.nextCursor
  };
}

export function isCurrentInboxResponse(input: { aborted: boolean; requestId: number; activeRequestId: number; responseQueryKey: string; activeQueryKey: string }) {
  return !input.aborted && input.requestId === input.activeRequestId && input.responseQueryKey === input.activeQueryKey;
}

/** Owns request acceptance, pagination and the row/count caches for a mounted Inbox. */
export function useInboxProjection({
  userId, active, readerMessageId, inboxPreferencesReady, mailSetupReady,
  initialInboxQuery, activeInboxQuery, emailMessages, onRowsLoaded, toast,
}: InboxProjectionOptions) {
  const transport = useProductTransport();
  const cachedInitialInboxPage = getCachedInboxPage(
    userId,
    initialInboxQuery,
  );
  const cachedInitialInboxCountSnapshot = getCachedInboxCountSnapshot(
    userId,
    initialInboxQuery,
  );
  const cachedInitialInboxPageIsUsable = Boolean(
    cachedInitialInboxPage &&
    (cachedInitialInboxPage.countsExact ||
      cachedInitialInboxPage.messages.length > 0),
  );
  const [inboxPage, setInboxPage] = useState<InboxPage>(
    () =>
      cachedInitialInboxPage ??
      buildFallbackInboxPage(emailMessages, initialInboxQuery.workflows, initialInboxQuery.category, inboxAccountIds(initialInboxQuery)),
  );
  const [inboxPageQueryKey, setInboxPageQueryKey] = useState(() =>
    inboxCacheKey(initialInboxQuery),
  );
  const [inboxFirstLoadComplete, setInboxFirstLoadComplete] = useState(
    () => !mailSetupReady || cachedInitialInboxPageIsUsable,
  );
  const [inboxPageHasRemoteData, setInboxPageHasRemoteData] = useState(() =>
    Boolean(cachedInitialInboxPage),
  );
  const [inboxLoading, setInboxLoading] = useState(false);
  const [inboxLoadingMore, setInboxLoadingMore] = useState(false);
  const [inboxLoadMoreError, setInboxLoadMoreError] = useState<string | null>(
    null,
  );
  const lastNotifiedInboxError = useRef<string | null>(null);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [inboxCountError, setInboxCountError] = useState(false);
  const [inboxLiveUpdateNotice, setInboxLiveUpdateNotice] = useState(false);
  const [inboxCountSnapshot, setInboxCountSnapshot] = useState(() =>
    cachedInitialInboxCountSnapshot
      ? {
          scope: inboxCountScopeKey(userId, initialInboxQuery),
          snapshot: cachedInitialInboxCountSnapshot,
        }
      : null,
  );
  // Reset the journal when the signed-in owner changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const readState = useMemo(() => new InboxReadState(), [userId]);
  useEffect(() => {
    readState.active = true;
    return () => {
      readState.active = false;
      inboxReadRequestRef.current = null;
      inboxRefreshQueuedRef.current = false;
      inboxAbortRef.current?.abort();
      inboxLoadMoreAbortRef.current?.abort();
      inboxLoadMoreAbortRef.current = null;
    };
  }, [readState]);
  const inboxPageRef = useRef<InboxPage>(inboxPage);
  const inboxCountSnapshotRef = useRef(inboxCountSnapshot);
  const commitCountSnapshot = useCallback((next: typeof inboxCountSnapshot) => {
    inboxCountSnapshotRef.current = next;
    setInboxCountSnapshot(next);
  }, []);
  const inboxPrefetchingRef = useRef(new Set<string>());
  const inboxRequestRef = useRef(0);
  const inboxLoadingRequestRef = useRef<number | null>(null);
  const inboxReadRequestRef = useRef<{ id: number; key: string; owner: string; revision: number } | null>(null);
  const startupPageRef = useRef<InboxStartupPage>(undefined);
  const inboxRefreshQueuedRef = useRef(false);
  const inboxAbortRef = useRef<AbortController | null>(null);
  const inboxLoadMoreAbortRef = useRef<AbortController | null>(null);
  const pendingExternalInboxRefreshRef = useRef(false);
  const exactCountScopeRef = useRef<string | null>(
    cachedInitialInboxCountSnapshot
      ? inboxCountScopeKey(userId, initialInboxQuery)
      : null,
  );
  const loadInboxRef = useRef<(options?: { background?: boolean; passive?: boolean }) => void>(
    () => undefined,
  );
  const activeInboxQueryKey = inboxCacheKey(activeInboxQuery);
  const activeInboxQueryKeyRef = useRef(activeInboxQueryKey);
  activeInboxQueryKeyRef.current = activeInboxQueryKey;
  const activeInboxQueryRef = useRef(activeInboxQuery);
  activeInboxQueryRef.current = activeInboxQuery;
  const commitPage = useCallback((page: InboxPage) => {
    inboxPageRef.current = page;
    setInboxPage(page);
  }, []);
  const inboxPageStore = useMemo(
    () =>
      new InboxPageStore({
        userId,
        getActiveQuery: () => activeInboxQueryRef.current,
        getActivePage: () => inboxPageRef.current,
        commitActivePage: (next) => commitPage(typeof next === "function" ? next(inboxPageRef.current) : next),
      }),
    [userId, commitPage],
  );
  const activeInboxCountScope = inboxCountScopeKey(
    userId,
    activeInboxQuery,
  );
  const cachedActiveInboxPage =
    inboxPageQueryKey === activeInboxQueryKey
      ? null
      : (inboxPageStore.getPage(activeInboxQueryKey) ??
        getCachedInboxPage(userId, activeInboxQuery));
  const displayedInboxPage =
    inboxPageQueryKey === activeInboxQueryKey
      ? inboxPage
      : cachedActiveInboxPage;
  const inboxQueryReady = Boolean(displayedInboxPage);
  const displayedInboxUnreadCounts =
    inboxCountSnapshot?.scope === activeInboxCountScope
      ? inboxCountSnapshot.snapshot.unreadCounts
      : getCachedInboxCountSnapshot(userId, activeInboxQuery)?.unreadCounts ?? null;
  /** Open (read or unread) counts for the same scope; Needs action shows these, like the Inbox badge. */
  const displayedInboxCounts =
    inboxCountSnapshot?.scope === activeInboxCountScope
      ? inboxCountSnapshot.snapshot.counts
      : getCachedInboxCountSnapshot(userId, activeInboxQuery)?.counts ?? null;

  const applyDraftOverridesToInboxPage = useCallback(
    (page: InboxPage) => inboxPageStore.applyDraftOverrides(page),
    [inboxPageStore],
  );
  const prefetchGeneration = useRef(0);
  const cancelPagination = useCallback(() => {
    inboxLoadMoreAbortRef.current?.abort();
    inboxLoadMoreAbortRef.current = null;
    setInboxLoadingMore(false);
    setInboxLoadMoreError(null);
  }, []);
  const cancelRequests = useCallback(() => {
    inboxAbortRef.current?.abort();
    inboxRequestRef.current++;
    inboxReadRequestRef.current = null;
    inboxRefreshQueuedRef.current = false;
    inboxLoadingRequestRef.current = null;
    setInboxLoading(false);
    cancelPagination();
  }, [cancelPagination]);

  useEffect(() => { cancelPagination(); }, [activeInboxQuery, cancelPagination]);

  const clearInboxCache = useCallback(() => {
    inboxPageStore.clearPages();
    cancelPagination();
    prefetchGeneration.current++;
    commitCountSnapshot(null);
    exactCountScopeRef.current = null;
    clearInboxCacheForUser(userId);
  }, [userId, inboxPageStore, cancelPagination, commitCountSnapshot]);

  const refreshNavigationCounts = useCallback(() => refreshInboxUnreadCounts(transport, userId), [userId, transport]);
  const inboxWasActive = useRef(active);
  useEffect(() => {
    const resumed = active && !inboxWasActive.current;
    inboxWasActive.current = active;
    if (!active) {
      cancelRequests();
    }
    if (!resumed) return;
    // Keep the global badge while forcing current rows/counts on return.
    const unreadCounts = getCachedInboxUnreadCounts(userId);
    clearInboxCache();
    if (unreadCounts) setCachedInboxUnreadCounts(userId, unreadCounts);
    clearCachedInboxLabels(userId);
  }, [active, cancelRequests, clearInboxCache, userId]);
  function acceptStartupPage(query: InboxQuery, firstPage: InboxStartupPage) {
    startupPageRef.current = firstPage;
    const key = inboxCacheKey(query);
    if (firstPage?.key === key && firstPage.payload.messages) {
      const payload = firstPage.payload;
      // Publish the matching page with its filters. The normal load effect
      // still owns counts, cache writes and refresh reconciliation.
      const counts = getCachedInboxCountSnapshot(userId, query);
      const page = readState.reconcile(applyDraftOverridesToInboxPage({
        ...payload,
        counts: counts?.counts ?? emptyInboxCounts(),
        unreadCounts: counts?.unreadCounts ?? emptyInboxCounts(),
        countsExact: Boolean(counts),
        hasPinned: payload.hasPinned ?? false,
        hasUnpinned: payload.hasUnpinned ?? false,
      }));
      commitPage(page);
      setInboxPageQueryKey(key);
      setInboxPageHasRemoteData(true);
    }
  }

  const loadInbox = useCallback(
    async ({ background = false, passive = false }: { background?: boolean; passive?: boolean } = {}) => {
      if (!active || readerMessageId || !inboxPreferencesReady) return;
      if (background && document.visibilityState === "hidden") return;
      const key = inboxCacheKey(activeInboxQuery);
      const running = inboxReadRequestRef.current;
      if (background && running?.key === key && running.owner === userId && running.revision === readState.revision) {
        // A timer carries no new evidence. Source/action changes require one
        // later read so a pre-change snapshot cannot satisfy the refresh.
        if (!passive) inboxRefreshQueuedRef.current = true;
        return;
      }
      inboxRefreshQueuedRef.current = false;
      cancelPagination();

      const countScope = inboxCountScopeKey(userId, activeInboxQuery);
      const cachedPage =
        inboxPageStore.getPage(key) ??
        getCachedInboxPage(userId, activeInboxQuery);
      const currentCountSnapshot =
        inboxCountSnapshotRef.current?.scope === countScope
          ? inboxCountSnapshotRef.current.snapshot
          : getCachedInboxCountSnapshot(userId, activeInboxQuery);
      if (currentCountSnapshot && inboxCountSnapshotRef.current?.scope !== countScope) {
        const restoredSnapshot = { scope: countScope, snapshot: currentCountSnapshot };
        commitCountSnapshot(restoredSnapshot);
      }
      const hasReusableCurrentExactCounts = Boolean(currentCountSnapshot);
      const cached =
        cachedPage && currentCountSnapshot
          ? {
              ...cachedPage,
              counts: currentCountSnapshot.counts,
              unreadCounts: currentCountSnapshot.unreadCounts,
              countsExact: true,
            }
          : cachedPage;
      if (cached) {
        if (cached !== cachedPage) inboxPageStore.cachePage(activeInboxQuery, cached);
        else inboxPageStore.rememberPage(key, cached);
        if (currentCountSnapshot) {
          exactCountScopeRef.current = countScope;
          if (!inboxQueryHasCountFilters(activeInboxQuery))
            setCachedInboxUnreadCounts(
              userId,
              currentCountSnapshot.unreadCounts,
            );
        }
        const hydratedCachedPage = readState.reconcile(applyDraftOverridesToInboxPage(cached));
        commitPage(hydratedCachedPage);
        setInboxPageQueryKey(key);
        setInboxPageHasRemoteData(true);
      }
      // Unread changes the same state represented by workflow badges. Reuse a
      // snapshot for workflow-only navigation, but refresh it for this filter
      // so the badge and the current unread list cannot diverge.
      const canReuseExactCounts =
        hasReusableCurrentExactCounts && !activeInboxQuery.unread && !readState.needsExactCounts;
      inboxAbortRef.current?.abort();
      const controller = new AbortController();
      inboxAbortRef.current = controller;
      const requestId = inboxRequestRef.current + 1;
      inboxRequestRef.current = requestId;
      inboxReadRequestRef.current = { id: requestId, key, owner: userId, revision: readState.revision };
      if (!background) {
        inboxLoadingRequestRef.current = requestId;
        setInboxLoading(true);
      }
      setInboxError(null);
      const readRevision = readState.revision;
      const isCurrentRequest = () =>
        inboxRequestRef.current === requestId && activeInboxQueryKeyRef.current === key && readState.active &&
        !controller.signal.aborted && readState.revision === readRevision && !inboxRefreshQueuedRef.current;
      setInboxCountError(false);
      let receivedCounts = false;
      const loadCounts = () => {
        if (canReuseExactCounts || !isCurrentRequest()) return;
        void transport.mailInbox.getInboxCountSnapshot(activeInboxQuery, controller.signal).then((snapshot) => {
          if (!isCurrentRequest()) return;
          receivedCounts = true;
          if (pendingExternalInboxRefreshRef.current) {
            pendingExternalInboxRefreshRef.current = false;
            if (inboxCountsChanged(currentCountSnapshot?.counts ?? inboxPageRef.current.counts, snapshot.counts) ||
                inboxCountsChanged(currentCountSnapshot?.unreadCounts ?? inboxPageRef.current.unreadCounts, snapshot.unreadCounts)) {
              setInboxLiveUpdateNotice(true);
            }
          }
          if (readState.mutations.size === 0) readState.needsExactCounts = false;
          const nextCountSnapshot = { scope: countScope, snapshot };
          exactCountScopeRef.current = countScope;
          setCachedInboxCountSnapshot(userId, activeInboxQuery, snapshot);
          commitCountSnapshot(nextCountSnapshot);
          if (!inboxQueryHasCountFilters(activeInboxQuery)) {
            setCachedInboxUnreadCounts(userId, snapshot.unreadCounts);
          }
          // Merge only counts into the latest rows. Never replace them with a captured page.
          const page = inboxPageStore.getPage(key);
          if (page) {
            const counted = { ...page, ...snapshot, countsExact: true };
            inboxPageStore.cachePage(activeInboxQuery, counted);
            commitPage(counted);
          }
        }).catch((error) => {
          if (isCurrentRequest() && !isAbortError(error)) setInboxCountError(true);
        });
      };
      try {
        const startupPage = startupPageRef.current;
        startupPageRef.current = undefined;
        const startupPayload = startupPage?.key === key ? startupPage.payload : undefined;
        const firstPage = startupPayload?.messages ? {
          ...startupPayload,
          counts: currentCountSnapshot?.counts ?? cached?.counts ?? inboxPageRef.current.counts,
          unreadCounts: currentCountSnapshot?.unreadCounts ?? cached?.unreadCounts ?? inboxPageRef.current.unreadCounts,
          countsExact: canReuseExactCounts,
          hasPinned: startupPayload.hasPinned ?? false,
          hasUnpinned: startupPayload.hasUnpinned ?? false,
        } : fetchInboxPage(transport, activeInboxQuery, {
          prefetchUserId: cached ? undefined : userId,
          fallbackCounts:
            currentCountSnapshot?.counts ??
            cached?.counts ??
            inboxPageRef.current.counts,
          fallbackUnreadCounts:
            currentCountSnapshot?.unreadCounts ??
            cached?.unreadCounts ??
            inboxPageRef.current.unreadCounts,
          fallbackCountsExact: canReuseExactCounts,
          includeCounts: false,
          signal: controller.signal,
        });
        // Give cold row requests priority. Cached rows can show while badges refresh.
        if (cached) loadCounts();
        let fresh = applyDraftOverridesToInboxPage(await firstPage);
        if (!isCurrentRequest()) return;
        // A bundle may have finished before the rows. Reuse it without waiting.
        const resolvedSnapshot = inboxCountSnapshotRef.current;
        if (resolvedSnapshot?.scope === countScope && (canReuseExactCounts || receivedCounts)) {
          fresh = { ...fresh, ...resolvedSnapshot.snapshot, countsExact: true };
        }
        fresh = readState.reconcile(fresh, false, readRevision);
        if (activeInboxQuery.unread) fresh = readState.keepOpenedRows(inboxPageRef.current, fresh, key);
        if (fresh.countsExact && readState.mutations.size === 0) readState.needsExactCounts = false;
        lastNotifiedInboxError.current = null;
        inboxPageStore.cachePage(activeInboxQuery, fresh);
        commitPage(fresh);
        setInboxPageQueryKey(key);
        setInboxPageHasRemoteData(true);
        onRowsLoaded();
      } catch (error) {
        if (isAbortError(error) || !isCurrentRequest()) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        setInboxError(message);
        if (lastNotifiedInboxError.current !== message) {
          toast({ tone: "error", body: message, durationMs: 6000 });
          lastNotifiedInboxError.current = message;
        }
        if (!cached) {
          commitPage(
            buildFallbackInboxPage(
              emailMessages,
              activeInboxQuery.workflows,
              activeInboxQuery.category,
              inboxAccountIds(activeInboxQuery),
            ),
          );
          setInboxPageQueryKey(key);
          setInboxPageHasRemoteData(false);
        }
      } finally {
        if (!cached) loadCounts();
        if (inboxReadRequestRef.current?.id === requestId) inboxReadRequestRef.current = null;
        if (readState.active && inboxRequestRef.current === requestId) {
          setInboxFirstLoadComplete(true);
          if (inboxLoadingRequestRef.current === requestId) {
            inboxLoadingRequestRef.current = null;
            setInboxLoading(false);
          }
          if (inboxRefreshQueuedRef.current && !controller.signal.aborted) {
            loadInboxRef.current({ background: true });
          }
        }
      }
    },
    [
      active,
      activeInboxQuery,
      applyDraftOverridesToInboxPage,
      cancelPagination,
      commitPage,
      commitCountSnapshot,
      inboxPageStore,
      onRowsLoaded,
      readerMessageId,
      inboxPreferencesReady,
      readState,
      toast,
      userId,
      transport,
      emailMessages,
    ],
  );

  const loadMoreInbox = useCallback(async () => {
    const current = inboxPageRef.current;
    const cursor = current.nextCursor;
    const queryKey = inboxCacheKey(activeInboxQuery);
    if (!cursor || inboxPageQueryKey !== queryKey || inboxLoadMoreAbortRef.current) return;
    const foregroundRequestId = inboxRequestRef.current;
    const readRevision = readState.revision;
    const controller = new AbortController();
    inboxLoadMoreAbortRef.current = controller;
    const isCurrentRequest = () =>
      inboxLoadMoreAbortRef.current === controller &&
      readState.active && readState.revision === readRevision &&
      isCurrentInboxResponse({
        aborted: controller.signal.aborted,
        requestId: foregroundRequestId,
        activeRequestId: inboxRequestRef.current,
        responseQueryKey: queryKey,
        activeQueryKey: activeInboxQueryKeyRef.current,
      });
    setInboxLoadingMore(true);
    setInboxLoadMoreError(null);
    try {
      let nextPage = applyDraftOverridesToInboxPage(
        await fetchInboxPage(transport, activeInboxQuery, {
          cursor,
          fallbackCounts: current.counts,
          fallbackUnreadCounts: current.unreadCounts,
          fallbackCountsExact: current.countsExact,
          fallbackMarkerPresence: current,
          includeCounts: false,
          signal: controller.signal,
        }),
      );
      if (!isCurrentRequest()) return;
      nextPage = readState.reconcile(nextPage, false, readRevision);
      const merged = mergeInboxPage(inboxPageRef.current, nextPage);
      inboxPageStore.cachePage(activeInboxQuery, merged);
      commitPage(merged);
    } catch (error) {
      if (isCurrentRequest() && !isAbortError(error)) {
        setInboxLoadMoreError(
          error instanceof Error ? error.message : String(error),
        );
      }
    } finally {
      if (inboxLoadMoreAbortRef.current === controller) {
        inboxLoadMoreAbortRef.current = null;
        setInboxLoadingMore(false);
      }
    }
  }, [activeInboxQuery, applyDraftOverridesToInboxPage, commitPage, inboxPageQueryKey, inboxPageStore, readState, transport]);

  const prefetchInboxPage = useCallback(
    async (query: InboxQuery) => {
      const key = inboxCacheKey(query);
      if (
        inboxPageStore.getPage(key) ||
        getCachedInboxPage(userId, query) ||
        inboxPrefetchingRef.current.size > 0
      )
        return;
      inboxPrefetchingRef.current.add(key);
      const generation = prefetchGeneration.current;
      const readRevision = readState.revision;
      try {
        const countScope = inboxCountScopeKey(userId, query);
        const fallbackCountsExact =
          exactCountScopeRef.current === countScope &&
          inboxPageRef.current.countsExact === true;
        let page = applyDraftOverridesToInboxPage(
          await warmInboxPage(transport, userId, query, {
            fallbackCounts: inboxPageRef.current.counts,
            fallbackUnreadCounts: inboxPageRef.current.unreadCounts,
            fallbackCountsExact,
            includeCounts: false,
          }),
        );
        if (!readState.active || readState.revision !== readRevision || generation !== prefetchGeneration.current) return;
        page = readState.reconcile(page, false, readRevision);
        if (!inboxPageStore.getPage(key)) inboxPageStore.cachePage(query, page);
      } catch {
        // Prefetch is opportunistic; foreground loading owns user-visible errors.
      } finally {
        inboxPrefetchingRef.current.delete(key);
      }
    },
    [applyDraftOverridesToInboxPage, inboxPageStore, userId, readState, transport],
  );

  useEffect(() => {
    loadInboxRef.current = (options) => {
      void loadInbox(options);
    };
  }, [loadInbox]);

  function reconcileReadStateInPages() {
    const current = inboxPageRef.current;
    const next = readState.reconcile(current);
    commitPage(next);
    inboxPageStore.reconcileCachedPages((page) => readState.reconcile(page));
    const navigationCounts = getCachedInboxUnreadCounts(userId);
    if (navigationCounts) {
      const unreadCounts = { ...navigationCounts };
      for (const workflow of inboxWorkflowViews) unreadCounts[workflow.id] = Math.max(0,
        unreadCounts[workflow.id] + next.unreadCounts[workflow.id] - current.unreadCounts[workflow.id]);
      setCachedInboxUnreadCounts(userId, unreadCounts);
    }
    // Update only the active scope's delta; never restore an old count bundle.
    const snapshot = inboxCountSnapshotRef.current;
    if (snapshot) {
      const unreadCounts = { ...snapshot.snapshot.unreadCounts };
      for (const workflow of inboxWorkflowViews) {
        unreadCounts[workflow.id] = Math.max(0, unreadCounts[workflow.id] +
          next.unreadCounts[workflow.id] - current.unreadCounts[workflow.id]);
      }
      const updated = { ...snapshot, snapshot: { ...snapshot.snapshot, unreadCounts } };
      commitCountSnapshot(updated);
    }
  }

  async function refreshExactInboxCountsWithoutCollapsingPages() {
    const current = inboxPageRef.current;
    const readRevision = readState.revision;
    const queryKey = activeInboxQueryKey;
    if (inboxPageQueryKey !== queryKey) return;
    const generation = inboxRequestRef.current;
    const [rawFirstPage, navigationUnreadCounts] = await Promise.all([
      fetchInboxPage(transport, activeInboxQuery, {
        fallbackCounts: current.counts,
        fallbackUnreadCounts: current.unreadCounts,
        fallbackCountsExact: current.countsExact,
        includeCounts: true,
      }),
      refreshInboxUnreadCounts(transport, userId),
    ]);
    if (!readState.active || readState.revision !== readRevision || activeInboxQueryKeyRef.current !== queryKey || inboxRequestRef.current !== generation) return;
    const firstPage = readState.reconcile(rawFirstPage, true, readRevision);
    const merged = {
      ...readState.reconcile(inboxPageRef.current),
      counts: firstPage.counts,
      unreadCounts: firstPage.unreadCounts,
      countsExact: true,
    };
    const snapshot = {
      counts: firstPage.counts,
      unreadCounts: firstPage.unreadCounts,
    };
    const nextCountSnapshot = {
      scope: inboxCountScopeKey(userId, activeInboxQuery),
      snapshot,
    };
    setCachedInboxCountSnapshot(userId, activeInboxQuery, snapshot);
    commitCountSnapshot(nextCountSnapshot);
    commitPage(merged);
    inboxPageStore.cachePage(activeInboxQuery, merged);
    const reconciledNavigation = { ...navigationUnreadCounts };
    for (const workflow of inboxWorkflowViews) reconciledNavigation[workflow.id] = Math.max(0,
      reconciledNavigation[workflow.id] + firstPage.unreadCounts[workflow.id] - rawFirstPage.unreadCounts[workflow.id]);
    setCachedInboxUnreadCounts(userId, reconciledNavigation);
  }

  return {
    inboxPage, inboxPageRef, inboxFirstLoadComplete, inboxPageHasRemoteData,
    inboxLoading, inboxLoadingMore, inboxLoadMoreError, inboxError, inboxCountError,
    inboxLiveUpdateNotice, setInboxLiveUpdateNotice,
    inboxPageStore, readState, activeInboxQueryRef, displayedInboxPage, inboxQueryReady,
    displayedInboxUnreadCounts, displayedInboxCounts, loadInbox, loadInboxRef, loadMoreInbox, prefetchInboxPage,
    clearInboxCache, acceptStartupPage, cancelPagination, reconcileReadStateInPages,
    refreshExactInboxCountsWithoutCollapsingPages, refreshNavigationCounts,
    foregroundLoading: inboxLoadingRequestRef,
    fenceReadCaches: () => fenceInboxReadCaches(userId),
    publishNavigationCounts: (counts: InboxViewCounts) => setCachedInboxUnreadCounts(userId, counts),
    noteExternalMessageChange: () => { pendingExternalInboxRefreshRef.current = true; },
    retryInbox: () => {
      lastNotifiedInboxError.current = null;
      loadInboxRef.current();
    },
  };
}
