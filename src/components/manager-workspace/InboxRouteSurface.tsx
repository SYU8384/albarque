"use client";
import { useProductTransport } from "@/lib/product-transport/context";
import { announceChange, onChange } from "@/lib/change-events";

import { startVisiblePolling } from "@/lib/visible-polling";
import { localizedCopy } from "@/lib/preferences";

import { useInboxRealtime } from "./inbox/use-inbox-realtime";
import { useInboxMailboxState } from "./inbox/use-inbox-mailbox-state";

import { useMailAccounts } from "@/components/email/use-mail-accounts";
import { MailAccountPicker } from "@/components/email/MailAccountPicker";
import { EmailSearchTools, MailboxSearch } from "@/components/email/EmailSearchTools";
import { attentionWorkflows } from "./inbox/mail-navigation";
import { InboxSelectionChips } from "./inbox/inbox-selection-chips";
import { InboxFolderNav, INBOX_MESSAGE_DRAG_TYPE } from "./inbox/inbox-folder-nav";
import { useSidebarInboxSlot } from "@/components/chrome/sidebar-inbox-slot";
import { importLegacyInboxExclusions, MAX_INBOX_CATEGORIES, regularMailStatuses, visibleInboxSelection, visibleMailStatuses, resolveInboxCategorySelection, resolveInboxStatusSelection, inboxAccountIds, inboxAccountScope } from "@/lib/inbox-query";
import { ApprovalInbox } from "./ApprovalInbox";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { usePathname, useSearchParams as useNextSearchParams } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import Link from "next/link";
import { mailingListNavigation } from "@/lib/mailing-lists";
import { createPortal } from "react-dom";
import { AlarmClock, AlarmClockOff, ArrowDownUp, ArrowLeft, Bell, BellOff, ChevronDown, FileText, Flag, FlagOff, FolderPlus, Forward, Inbox as InboxIcon, Mail, MailCheck, MoreHorizontal, OctagonAlert, Plus, Pin, PinOff, ReplyAll, Send, Trash2, X } from "lucide-react";
import { toComposeRecipients } from "./inbox/compose";
import { hasConnectedEmailConnector, isMailSetupReady, usesMailForwarding } from "@/components/manager-desk-workflows";
import { GmailSyncStatus } from "./GmailSyncStatus";
import { Banner } from "@/components/primitives/Banner";
import { CategoryManager } from "@/components/email/CategoryManager";
import { EmptyState } from "@/components/primitives/EmptyState";
import { useOptionalToast } from "@/components/primitives/Toast";
import { navigateClient, subscribeClientNavigation, useClientPathname, useClientSearchParams } from "@/lib/client-navigation";
import type { GmailSyncHealth } from "@/lib/api/gmail";
import { loadClientResource, updateClientResource } from "@/lib/client-resource-cache";

import type { BulkEmailMessageAction, EmailLabelWithCounts, EmailTriageFlag, EmailTriagePriority, EmailMessageCommand, InboxMessageDetail, InboxMessageListItem, InboxSort, MailStatus, ProposalDependency, ProposalFieldEvidence, ProposalMatchCandidate, ProposalSource, PendingEmailDraft, RoutedEmailMessage, WorkspaceObjectDetailContext, WorkspaceObjectSourceRef, ReviewPacketSummary } from "@/lib/types";
import { useManagerWorkspace } from "./ManagerWorkspaceProvider";
import { clearCachedInboxLabels, emptyInboxCounts, getCachedInboxLabels, inboxCacheKey, loadInboxCategorySettings, setCachedInboxLabels, type InboxPage, type InboxQuery } from "./inbox-cache";
import { useInboxProjection } from "./inbox-projection";
import { canPinInboxMessage, isCompactInboxViewport, inboxWorkflowViews } from "./inbox/inbox-format";
import { cloneInboxBulkSelection } from "./inbox/inbox-types";
import { useAccountDrafting } from "./inbox/use-account-drafting";
import { runInboxCommand } from "./inbox/run-inbox-command";
import { EmailReader } from "./EmailReader";
import { availableInboxLabels, refreshCategoryLabels } from "./inbox/inbox-category-labels";
import { saveEmailFollowUp } from "./inbox/save-follow-up";
import { createInboxBulkActions } from "./inbox/inbox-bulk-actions";
import { createInboxDraftActions } from "./inbox/inbox-draft-actions";
import { createInboxMessageCommands } from "./inbox/inbox-message-commands";
import { createInboxReadChanges } from "./inbox/inbox-read-changes";
import { createInboxTriageSaves } from "./inbox/inbox-triage-saves";
import { adjustCategoryUnread, applyBulkReadToPage, bulkSelectionIncludes, navigationCountsAfterBulkRead, neighbourSelection, reconcileCommandResult, reconcileMessageDrafts, reconcileSavedLabels, selectionAfterRemoval } from "./inbox/inbox-command-effects";
import type { CompactInboxAction, InboxBulkSelection } from "./inbox/inbox-types";
import { StandaloneMailboxPanel } from "./inbox/mailbox-panel";
import { inboxMessageDrafts, withInboxMessageDraft, withoutInboxMessageDraft, buildFallbackInboxItems, mailStatusForEmailCommand, getMessageTriage } from "./inbox/inbox-fallback-projection";
import { V2InboxFilters } from "./inbox/inbox-filters";
import { InboxMailboxPicker, inboxMailboxLabels, type InboxMailbox } from "./inbox/mailbox-picker";
import { SnoozeDialog } from "@/components/primitives/SnoozePicker";
import { adjacentConversationId, availableInboxShortcuts, inboxRowDomId, type InboxShortcutHandlers } from "./inbox/inbox-shortcuts";
import { useInboxShortcuts } from "./inbox/use-inbox-shortcuts";
import { InboxShortcutHelp, InboxShortcutsButton } from "./inbox/inbox-shortcut-help";
import { useKeyboardShortcutsEnabled } from "@/lib/keyboard-shortcuts-preference";
import { isSnoozed, snoozeReturnLabel } from "@/lib/snooze";
import { needsActionReason } from "./inbox/needs-action-reason";
import { canToggleInboxMute, inboxMuteArchives, inboxMuteCommandFor, runInboxMuteCommand, undoInboxMute, type InboxMuteCommand } from "./inbox/inbox-mute";
import { InboxMessageListRow } from "./inbox/message-list-row";
import { MailboxSearchSection, mailboxSearchAccounts, useMailboxSearch } from "./inbox/mailbox-search-section";
import { groupEmailDeliveries } from "@/lib/email-attention";
import { InboxBulkActionBar } from "./inbox/bulk-action-bar";
import { EmailMessageCard } from "./inbox/email-message-card";
import { cycleInboxChip, inboxQueryForChipSelections, parseInboxFilterParams, splitPersistedInboxFilters, parseInboxPriority, parseInboxFlag, parseInboxSort } from "./inbox/inbox-filter-params";
import { hasInboxFilterParams, readInboxChipSelections, saveInboxChipSelections, takeInboxPreferences } from "./inbox/inbox-startup";
import { getEmailMessageActionModelV2 } from "./inbox/email-action-model";
import { mailStatusFor } from "@/lib/triage-decision";

type ObjectSurface =
  "people" | "opportunities" | "tasks" | "calendar" | "plans";

type WorkView = "focus" | "projects" | "tasks" | "opportunities" | "calendar";

type KnowledgeView = "notes" | "memory";

type ManagedEmailLinksSummary = {
  links: WorkspaceObjectSourceRef[];
  packets: ReviewPacketSummary[];
};

type ObjectDetailResponse = {
  detail?: WorkspaceObjectDetailContext;
  error?: string;
};


/**
 * The Inbox, or, where a source email is shown beside something else (Today, an Update's source
 * window), only that email. The two share the Inbox's caches and read-state rules but nothing else.
 */
export function InboxRouteSurface({ active = true, readerMessageId, readerMessage }: {
  active?: boolean;
  readerMessageId?: string;
  readerMessage?: InboxMessageListItem;
} = {}) {
  if (readerMessageId) return <EmailReader messageId={readerMessageId} message={readerMessage} />;
  return <InboxListSurface active={active} />;
}

function InboxListSurface({ active = true }: { active?: boolean } = {}) {
  const { emailTools } = useProductTransport();
  const transport = useProductTransport();
  const { mailLabels } = useProductTransport();
  const { mailMessages } = useProductTransport();
  const { mailGmail } = useProductTransport();
  const { email, mailAccounts: mailApi } = useProductTransport();
  const t = useTranslations("route");
  const tProject = useTranslations("projects");
  const tInbox = useTranslations("route.inbox.empty");
  const tQueues = useTranslations("inbox.queues");
  const tInboxFilters = useTranslations("inboxFilters");
  const tWorkflow = useTranslations("inbox.classification.workflows");
  const mailLocale = useLocale();
  const tSnooze = useTranslations("snooze");
  const tMute = useTranslations("mute");
  const mailChinese = mailLocale === "zh-CN";
  const mailingListLabel = localizedCopy(mailLocale, "Mailing lists", "邮件订阅", "メールリスト");
  const manager = useManagerWorkspace();
  const mailAccounts=useMailAccounts();
  const { signatureForAccount, preferencesForAccount, saveDefaultSignature, replyExcludedEmails } = useAccountDrafting(manager, mailAccounts);

  const hasCanonicalMail=mailAccounts.enabled && mailAccounts.accounts.some(account=>account.status === "connected");
  const mailSetupReady = isMailSetupReady(manager.workspace) || hasCanonicalMail;
  const gmailOAuthConnected = manager.workspace.connectors.some(
    (connector) =>
      connector.kind === "gmail" &&
      connector.status === "connected" &&
      connector.emailAuthMethod === "oauth",
  );
  const refreshEmailSetupState = manager.refreshEmailSetupState;
  const frameworkPathname = usePathname();
  const pathname = useClientPathname(frameworkPathname);
  const searchParams = useClientSearchParams(useNextSearchParams());
  const refineOpen =
    pathname === "/inbox" && searchParams.get("refine") === "filters";
  const { toast } = useOptionalToast();

  const [gmailSyncBusy, setGmailSyncBusy] = useState(false);
  const gmailSync = useMemo(() => ({
    health: null as GmailSyncHealth | null,
    checkedAt: -Infinity,
    healthRequest: null as Promise<GmailSyncHealth | null> | null,
    inFlight: false,
    retryUntil: 0,
    active: true,
  }), [gmailOAuthConnected, manager.userId]);
  const [gmailHealthSnapshot, setGmailHealthSnapshot] = useState<{
    scope: typeof gmailSync;
    health: GmailSyncHealth | null;
  } | null>(null);
  const gmailSyncHealth = gmailHealthSnapshot?.scope === gmailSync
    ? gmailHealthSnapshot.health
    : null;

  const refreshGmailSyncHealth = useCallback((force = false) => {
    if (gmailSync.healthRequest) return gmailSync.healthRequest;
    if (!force && Date.now() - gmailSync.checkedAt < 60_000) {
      return Promise.resolve(gmailSync.health);
    }
    gmailSync.healthRequest = mailGmail.getGmailSyncHealth().catch(() => null).then((payload) => {
      const previousHealth = gmailSync.health;
      gmailSync.checkedAt = Date.now();
      gmailSync.health = payload?.status ? payload : null;
      if (gmailSync.active && (previousHealth || gmailSync.health)) {
        setGmailHealthSnapshot({ scope: gmailSync, health: gmailSync.health });
      }
      return gmailSync.health;
    }).finally(() => {
      gmailSync.healthRequest = null;
    });
    return gmailSync.healthRequest;
  }, [gmailSync, mailGmail]);

  useEffect(() => {
    if (!active) return;
    gmailSync.active = true;
    void refreshGmailSyncHealth();
    return () => { gmailSync.active = false; };
  }, [active, gmailSync, refreshGmailSyncHealth]);
  const requestedMailbox = searchParams.get("mailbox");
  const legacyMailbox = searchParams.getAll("workflow").find(value => value === "spam" || value === "trash");
  const { mailboxView, outboundView, specialWorkflow, snoozedView, mutedView, composeOpen, setComposeOpen, mailboxSearch, setMailboxSearch, mailboxAccount, setMailboxAccount, mailboxRange, setMailboxRange, mailboxChanged, setMailboxChanged, outboundLeaveRef, mailboxSourceRef } = useInboxMailboxState(requestedMailbox, legacyMailbox);
  const manageCategoriesButtonRef = useRef<HTMLButtonElement>(null);

  const refineReturnHrefRef = useRef("/inbox");
  const messageReturnFocusRef = useRef<HTMLElement | null>(null);
  const shouldRestoreMessageFocusRef = useRef(false);
  const tInboxConversationStatus = (message: InboxMessageListItem) => {
    const reason = needsActionReason(message);
    if (reason?.kind === "reply") return tQueues("steps.replyNeeded");
    if (reason?.kind === "todo") return reason.task ? tQueues("steps.toDoTask", { task: reason.task }) : tQueues("steps.toDo");
    const status = mailStatusFor(message.triage);
    return tQueues(`steps.${status === "waiting" ? "fyi" : status}`);
  };
  const initialInboxFilters = parseInboxFilterParams(searchParams);
  const [statusSelection, setStatusSelection] = useState<string[]>(() => [
    ...(searchParams.get("mailView") === "following" ? ["fyi"] :
      searchParams.get("mailView") === "inbox" && !initialInboxFilters.workflows.length ? attentionWorkflows :
      initialInboxFilters.workflows.filter(value => value !== "spam" && value !== "trash")),
    ...searchParams.getAll("excludeWorkflow").filter(value => visibleMailStatuses.some(status => status === value)).map(value => "!" + value),
  ]);
  const mailStatusFilter = useMemo(() => specialWorkflow ? [specialWorkflow] : resolveInboxStatusSelection(statusSelection), [specialWorkflow, statusSelection]);
  const [priorityFilter, setPriorityFilter] = useState<
    EmailTriagePriority | "all"
  >(() => parseInboxPriority(searchParams.get("priority")) ?? "all");
  const [flagFilter, setFlagFilter] = useState<EmailTriageFlag | "all">(
    () => parseInboxFlag(searchParams.get("flag")) ?? "all",
  );
  const [flaggedOnly, setFlaggedOnly] = useState(
    () => searchParams.get("flagged") === "true",
  );
  const [unreadOnly, setUnreadOnly] = useState(
    () => searchParams.get("unread") === "true",
  );
  const [sortOrder, setSortOrder] = useState<InboxSort>(
    () => parseInboxSort(searchParams.get("sort")) ?? "newest",
  );
  const [categoryFilter, setCategoryFilter] = useState<string[]>(
    () => initialInboxFilters.categories,
  );
  const queryCategories = useMemo(() => resolveInboxCategorySelection(mailStatusFilter, categoryFilter), [mailStatusFilter, categoryFilter]);
  const [searchInput, setSearchInput] = useState(
    () => searchParams.get("q") ?? "",
  );
  const [searchQuery, setSearchQuery] = useState(
    () => searchParams.get("q") ?? "",
  );
  const [selectedInboxMessageId, setSelectedInboxMessageId] = useState<
    string | null
  >(() => searchParams.get("message"));

  const [messageToolbar, setMessageToolbar] = useState<HTMLDivElement | null>(null);
  const [advancedSearchTarget, setAdvancedSearchTarget] = useState<HTMLDivElement | null>(null);
  const [contextPosition, setContextPosition] = useState<{ x: number; y: number; statusOnly?: boolean } | null>(null);
  const [contextBulkToolbar, setContextBulkToolbar] = useState<HTMLDivElement | null>(null);
  const [longPressMessage, setLongPressMessage] =
    useState<InboxMessageListItem | null>(null);
  const [pendingCompactInboxAction, setPendingCompactInboxAction] = useState<{
    action: CompactInboxAction;
    command?: EmailMessageCommand;
    messageId: string;
  } | null>(null);
  const [deepLinkedInboxMessage, setDeepLinkedInboxMessage] =
    useState<InboxMessageDetail | null>(null);
  const [bulkSelection, setBulkSelection] = useState<InboxBulkSelection>(
    () => ({ mode: "ids", ids: new Set() }),
  );
  const modifierSelectionStarted = useRef(false);
  const [bulkSelectionAnchorId, setBulkSelectionAnchorId] = useState<
    string | null
  >(null);
  const [bulkActionBusy, setBulkActionBusy] =
    useState<BulkEmailMessageAction | null>(null);
  const [emptyingTrash, setEmptyingTrash] = useState(false);
  const [emptyTrashBusy, setEmptyTrashBusy] = useState(false);
  const [emptyTrashError, setEmptyTrashError] = useState<string | null>(null);
  const longPressTriggerRef = useRef<HTMLElement | null>(null);
  const longPressSheetRef = useRef<HTMLElement | null>(null);
  const mailAccountFilterKey = [...new Set(searchParams.getAll("accountId"))].sort().join(",");
  const mailAccountFilter = useMemo(() => mailAccountFilterKey ? mailAccountFilterKey.split(",") : [], [mailAccountFilterKey]);
  const readChipSelections = (accountKey: string) => readInboxChipSelections(manager.userId, accountKey);
  function updateChipSelections(statuses: string[], categories: string[], accountKey = mailAccountFilterKey) {
    setStatusSelection(visibleInboxSelection(statuses));
    setCategoryFilter(categories);
    saveInboxChipSelections(manager.userId, accountKey, statuses, categories);
  }
  const mailboxSwitchRevision = useRef(0);
  const showReceivingAccount = mailAccounts.accounts.length > 1 && mailAccountFilter.length !== 1;
  // "Search all of <address>": runs only on click, under the local search results.
  const wholeMailboxSearch = useMailboxSearch(searchQuery.trim(), (accountId, query) => mailApi.search(accountId, query),
    () => announceChange("emailConversation"));
  const mailboxSearchTargets = searchQuery.trim() && !snoozedView && !mutedView && mailAccounts.enabled
    ? mailboxSearchAccounts(mailAccounts.accounts, mailAccountFilter) : [];
  const initialInboxQuery: InboxQuery = {
    ...inboxAccountScope(mailAccountFilter),
    // The Snoozed and Muted views list their conversations from every Inbox section, Archived included.
    workflows: snoozedView || mutedView ? regularMailStatuses : mailStatusFilter,
    conversations: true,
    includeOutgoing: true,
    category: snoozedView || mutedView ? [] : queryCategories,
    ...(snoozedView ? { snoozed: true } : {}),
    ...(mutedView ? { muted: true } : {}),
    flag: flagFilter,
    flagged: flaggedOnly,
    unread: unreadOnly,
    priority: priorityFilter,
    q: searchQuery,
    sort: sortOrder,
  };
  const [initialFiltersFromUrl] = useState(() =>
    hasInboxFilterParams(searchParams),
  );
  const [inboxPreferencesReady, setInboxPreferencesReady] = useState(initialFiltersFromUrl);

  const [inboxRealtimeConnected, setInboxRealtimeConnected] = useState(false);
  const [pendingPinMessageIds, setPendingPinMessageIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [pendingCategoryPinIds, setPendingCategoryPinIds] = useState<
    Set<string>
  >(() => new Set());
  const [categoryLabels, setCategoryLabels] = useState<EmailLabelWithCounts[]>(
    () => getCachedInboxLabels(manager.userId) ?? [],
  );
  const inboxMessageListRef = useRef<HTMLDivElement | null>(null);
  const inboxLayoutSnapshotRef = useRef<Map<string, DOMRect> | null>(null);
  const pendingPinMessageIdsRef = useRef(new Set<string>());
  const locallyReconciledMessageEventsRef = useRef(new Map<string, number>());
  const loadCategoriesRef = useRef<() => void>(() => undefined);
  const activeInboxQuery = useMemo<InboxQuery>(
    () => ({
      ...inboxAccountScope(mailAccountFilter),
      workflows: snoozedView || mutedView ? regularMailStatuses : mailStatusFilter,
      includeOutgoing: true,
      conversations: true,
      category: snoozedView || mutedView ? [] : queryCategories,
      ...(snoozedView ? { snoozed: true } : {}),
      ...(mutedView ? { muted: true } : {}),
      flag: flagFilter,
      flagged: flaggedOnly,
      unread: unreadOnly,
      priority: priorityFilter,
      q: searchQuery,
      sort: sortOrder,
    }),
    [
      mailAccountFilter,
      mailStatusFilter,
      queryCategories,
      flagFilter,
      flaggedOnly,
      unreadOnly,
      priorityFilter,
      searchQuery,
      sortOrder,
      snoozedView,
      mutedView,
    ],
  );
  const activeInboxQueryKey = inboxCacheKey(activeInboxQuery);
  const onInboxRowsLoaded = useCallback(() => loadCategoriesRef.current(), []);
  const {
    inboxPage, inboxPageRef, inboxFirstLoadComplete, inboxPageHasRemoteData,
    inboxLoading, inboxLoadingMore, inboxLoadMoreError, inboxError, inboxCountError,
    inboxLiveUpdateNotice, setInboxLiveUpdateNotice,
    inboxPageStore, readState, activeInboxQueryRef, displayedInboxPage, inboxQueryReady,
    displayedInboxUnreadCounts, displayedInboxCounts, loadInbox, loadInboxRef, loadMoreInbox, prefetchInboxPage,
    clearInboxCache, acceptStartupPage, cancelPagination, reconcileReadStateInPages,
    refreshExactInboxCountsWithoutCollapsingPages, refreshNavigationCounts, foregroundLoading,
    noteExternalMessageChange, fenceReadCaches, publishNavigationCounts,
    retryInbox,
  } = useInboxProjection({
    userId: manager.userId, active, readerMessageId: null, inboxPreferencesReady, mailSetupReady,
    initialInboxQuery, activeInboxQuery, emailMessages: manager.workspace.emailMessages,
    onRowsLoaded: onInboxRowsLoaded, toast,
  });

  useEffect(() => {
    if (!inboxLiveUpdateNotice) return undefined;
    const timeout = window.setTimeout(
      () => setInboxLiveUpdateNotice(false),
      5000,
    );
    return () => window.clearTimeout(timeout);
  }, [inboxLiveUpdateNotice, setInboxLiveUpdateNotice]);

  useLayoutEffect(() => {
    const before = inboxLayoutSnapshotRef.current;
    if (!before) return;
    inboxLayoutSnapshotRef.current = null;
    const list = inboxMessageListRef.current;
    if (!list) return;

    const finishers: number[] = [];
    for (const element of list.querySelectorAll<HTMLElement>(
      "[data-inbox-layout-key]",
    )) {
      const key = element.dataset.inboxLayoutKey;
      if (!key) continue;
      const previous = before.get(key);
      if (!previous) {
        if (element.dataset.inboxGroupHeader === "true") {
          element.classList.add("om-inbox-group-header-enter");
          finishers.push(
            window.setTimeout(
              () => element.classList.remove("om-inbox-group-header-enter"),
              190,
            ),
          );
        }
        continue;
      }
      const next = element.getBoundingClientRect();
      const deltaX = previous.left - next.left;
      const deltaY = previous.top - next.top;
      if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) continue;
      element.style.transform = `translate(${deltaX}px, ${deltaY}px)`;
      void element.offsetHeight;
      element.classList.add("om-inbox-layout-flip");
      const requestFrame =
        window.requestAnimationFrame ??
        ((callback: FrameRequestCallback) =>
          window.setTimeout(() => callback(performance.now()), 0));
      const frame = requestFrame(() => {
        element.style.transform = "";
      });
      finishers.push(frame);
      finishers.push(
        window.setTimeout(
          () => element.classList.remove("om-inbox-layout-flip"),
          210,
        ),
      );
    }
  }, [displayedInboxPage]);

  function captureInboxListLayout() {
    const list = inboxMessageListRef.current;
    if (
      !list ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const snapshot = new Map<string, DOMRect>();
    for (const element of list.querySelectorAll<HTMLElement>(
      "[data-inbox-layout-key]",
    )) {
      const key = element.dataset.inboxLayoutKey;
      if (key) snapshot.set(key, element.getBoundingClientRect());
    }
    inboxLayoutSnapshotRef.current = snapshot;
  }

  function setPinMutationPending(messageId: string, pending: boolean) {
    if (pending) pendingPinMessageIdsRef.current.add(messageId);
    else pendingPinMessageIdsRef.current.delete(messageId);
    setPendingPinMessageIds(new Set(pendingPinMessageIdsRef.current));
  }

  function reconcileMarkerMessage(updatedMessage: InboxMessageListItem) {
    inboxPageStore.reconcileMarkerMessage(updatedMessage);
  }

  const setParams = useCallback(
    (
      updates: Record<string, string | string[] | null>,
      options: { replace?: boolean; state?: unknown } = {},
    ) => {
      if (pathname !== "/inbox" || window.location.pathname !== "/inbox") return;
      const next = new URLSearchParams(window.location.search);
      for (const [key, value] of Object.entries(updates)) {
        if (Array.isArray(value)) {
          const existing = next.getAll(key);
          const desired = Array.from(
            new Set(value.filter((entry) => Boolean(entry))),
          );
          const same =
            existing.length === desired.length &&
            existing.every((entry, index) => entry === desired[index]);
          if (!same) {
            next.delete(key);
            for (const entry of desired) next.append(key, entry);
          }
        } else if (value === null || value === "all" || value === "") {
          next.delete(key);
        } else {
          next.set(key, value);
        }
      }
      const ordered = new URLSearchParams();
      const canonicalKeys = [
        "workflow",
        "excludeWorkflow",
        "mailView",
        "category",
        "priority",
        "flag",
        "flagged",
        "unread",
        "q",
        "sort",
        "refine",
        "categoryPicker",
      ];
      for (const key of canonicalKeys) {
        for (const value of next.getAll(key)) ordered.append(key, value);
      }
      next.forEach((value, key) => {
        if (!canonicalKeys.includes(key)) ordered.append(key, value);
      });
      const query = ordered.toString();
      const href = query ? `${pathname}?${query}` : pathname;
      if (options.state !== undefined) {
        navigateClient(href, {
          replace: options.replace,
          state: options.state,
        });
        return;
      }
      navigateClient(href, {
        preserveState: true,
        replace: options.replace ?? true,
      });
    },
    [searchParams, pathname],
  );

  const inboxMessageReturnHref = useCallback(() => {
    const parentParams = new URLSearchParams(searchParams.toString());
    parentParams.delete("message");
    const query = parentParams.toString();
    return query ? `${pathname}?${query}` : pathname;
  }, [pathname, searchParams]);

  const openInboxRefine = useCallback(() => {
    if (pathname !== "/inbox") return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete("categoryPicker");
    next.set("refine", "filters");
    const returnParams = new URLSearchParams(next);
    returnParams.delete("refine");
    refineReturnHrefRef.current =
      returnParams.size > 0
        ? `${pathname}?${returnParams.toString()}`
        : pathname;
    navigateClient(`${pathname}?${next.toString()}`, {
      state: { albarqueOverlay: "inbox-refine" },
    });
  }, [pathname, searchParams]);

  const closeInboxRefine = useCallback(() => {
    if (pathname !== "/inbox") return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete("refine");
    const query = next.toString();
    const returnHref = query ? `${pathname}?${query}` : pathname;
    refineReturnHrefRef.current = returnHref;
    // Explicit dismissal must not depend on asynchronous history traversal.
    navigateClient(returnHref, { replace: true, state: null });
  }, [pathname, searchParams]);

  useEffect(() => {
    if (!refineOpen || !pathname) return undefined;
    const returnParams = new URLSearchParams(searchParams.toString());
    returnParams.delete("refine");
    refineReturnHrefRef.current =
      returnParams.size > 0
        ? `${pathname}?${returnParams.toString()}`
        : pathname;

    const preserveInboxOnBack = () => {
      const current = new URL(window.location.href);
      if (
        current.pathname === "/inbox" &&
        current.searchParams.get("refine") === "filters"
      )
        return;
      navigateClient(refineReturnHrefRef.current, {
        replace: true,
        state: null,
      });
    };
    window.addEventListener("popstate", preserveInboxOnBack);
    return () => window.removeEventListener("popstate", preserveInboxOnBack);
  }, [pathname, refineOpen, searchParams]);


  const loadCategories = useCallback(async () => {
    if (!active) return;
    await refreshCategoryLabels(transport, manager.userId, readState, setCategoryLabels);
  }, [active, manager.userId, readState, transport]);

  const refreshCategoryCounts = useCallback(() => {
    clearCachedInboxLabels(manager.userId);
    void loadCategories();
  }, [loadCategories, manager.userId]);

  const toggleCategoryPin = useCallback(
    async (label: EmailLabelWithCounts) => {
      if (pendingCategoryPinIds.has(label.id)) return;
      const nextPinned = !label.isPinned;
      const previousLabels = categoryLabels;
      const optimisticLabels = previousLabels.map((candidate) =>
        candidate.id === label.id
          ? { ...candidate, isPinned: nextPinned }
          : candidate,
      );
      setCategoryLabels(optimisticLabels);
      setCachedInboxLabels(manager.userId, optimisticLabels);
      setPendingCategoryPinIds((current) => new Set(current).add(label.id));
      try {
        const payload = await mailLabels.patchEmailLabel(
          label.id,
          { isPinned: nextPinned },
          "Could not update the category filter bar.",
        );
        if (!payload.label)
          throw new Error("Could not update the category filter bar.");
        setCategoryLabels((current) => {
          const confirmed = current.map((candidate) =>
            candidate.id === label.id
              ? { ...candidate, ...payload.label, counts: candidate.counts }
              : candidate,
          );
          setCachedInboxLabels(manager.userId, confirmed);
          return confirmed;
        });
      } catch (error) {
        setCategoryLabels(previousLabels);
        setCachedInboxLabels(manager.userId, previousLabels);
        toast({
          tone: "error",
          body: error instanceof Error ? error.message : String(error),
          durationMs: 6000,
        });
      } finally {
        setPendingCategoryPinIds((current) => {
          const next = new Set(current);
          next.delete(label.id);
          return next;
        });
      }
    },
    [categoryLabels, manager.userId, pendingCategoryPinIds, toast, mailLabels],
  );

  useEffect(() => {
    loadCategoriesRef.current = () => {
      void loadCategories();
    };
  }, [loadCategories]);

  useEffect(() => {
    if (active && inboxPreferencesReady) loadInboxRef.current();
  }, [active, activeInboxQueryKey, inboxPreferencesReady, loadInboxRef, manager.userId]);

  async function triggerGmailSyncNow() {
    if (gmailSyncBusy) return;
    setGmailSyncBusy(true);
    try {
      const { ok, payload } = await mailGmail.requestGmailSync({ force: true });
      if (!ok) {
        toast({
          tone: "error",
          title: "Gmail sync failed",
          body:
            payload?.error ??
            "Albarque could not sync Gmail. Try reconnecting Gmail in Settings.",
        });
        return;
      }
      if (payload?.retryAt) {
        toast({
          tone: "info",
          title: "Gmail sync is waiting to retry",
          body: "Albarque will retry once Gmail sync is available again.",
        });
        return;
      }
      if (payload?.busy) {
        toast({
          tone: "info",
          title: "Gmail sync already running",
          body: "New mail will appear as soon as the current sync finishes.",
        });
        return;
      }
      if (payload?.reason === "reauth_required") {
        toast({
          tone: "warning",
          title: "Reconnect Gmail",
          body: "Gmail needs permission again before Albarque can read new mail.",
        });
        return;
      }
      if (payload?.reason === "no_route") {
        toast({
          tone: "error",
          title: "Gmail Inbox is not ready",
          body: "Gmail is connected, but Albarque has no Inbox route for this workspace yet.",
        });
        return;
      }
      if (payload?.reason === "no_credential") {
        toast({
          tone: "warning",
          title: "Reconnect Gmail",
          body: "Connect Gmail in Settings before syncing mail.",
        });
        return;
      }
      if ((payload?.imported ?? 0) > 0) {
        void loadInboxRef.current();
      }
      if (payload?.reconciliation?.status === "in_progress") {
        toast({
          tone: "info",
          title: "Gmail rescan in progress",
          body: `Imported ${payload.imported ?? 0} messages. Albarque will continue the 30-day rescan automatically.`,
        });
      } else if (payload?.reconciliation?.status === "complete") {
        toast({
          tone: "success",
          title: "Gmail rescan complete",
          body: `Imported ${payload.imported ?? 0} messages from the final batch.`,
        });
      } else {
        toast({
          tone: "success",
          title: "Gmail synced",
          body: `Imported ${payload?.imported ?? 0} new messages.`,
        });
      }
    } catch {
      toast({
        tone: "error",
        title: "Gmail sync failed",
        body: "Albarque could not reach Gmail. Try again or reconnect Gmail in Settings.",
      });
    } finally {
      setGmailSyncBusy(false);
      void refreshGmailSyncHealth(true);
    }
  }

  async function emptyTrash() {
    if (trashCount === 0) {
      setEmptyingTrash(false);
      return;
    }
    setEmptyTrashBusy(true);
    setEmptyTrashError(null);
    try {
      const params = new URLSearchParams({
        inbox: "true",
        workflow: "trash",
        limit: "200",
      });
      const { ok, payload } = await mailMessages.queryEmailMessages(params);
      if (!ok) throw new Error("Could not load trash messages.");
      const messageIds = (payload.messages ?? [])
        .map((message) => message.id)
        .filter(Boolean);

      if (messageIds.length === 0) {
        setEmptyingTrash(false);
        return;
      }

      await mailGmail.permanentDeleteMessages(messageIds, "Failed to empty trash.");
      setEmptyingTrash(false);
      void loadInboxRef.current();
    } catch (error) {
      setEmptyTrashError(
        error instanceof Error ? error.message : String(error),
      );
      setEmptyTrashBusy(false);
    }
  }

  useEffect(() => {
    const refresh = () => { clearInboxCache(); loadInboxRef.current({ background: true }); };
    return onChange("followUps", refresh);
  }, [clearInboxCache, loadInboxRef]);
  const syncGmailInboxInBackground = useCallback(async () => {
    if (!gmailOAuthConnected || gmailSync.inFlight) return 0;
    gmailSync.inFlight = true;
    try {
      const health = await refreshGmailSyncHealth();
      if (!gmailSync.active || document.visibilityState !== "visible") return 0;
      if (health?.preferPush || health?.status === "not_connected" || health?.status === "reauth_required") return 0;
      const retryAt = health?.retryAt ? Date.parse(health.retryAt) : NaN;
      if (Number.isFinite(retryAt)) gmailSync.retryUntil = Math.max(gmailSync.retryUntil, retryAt);
      if (Date.now() < gmailSync.retryUntil) return 0;

      const { ok, payload } = await mailGmail.requestGmailSync();
      const serverRetryAt = payload?.retryAt ? Date.parse(payload.retryAt) : NaN;
      if (Number.isFinite(serverRetryAt)) {
        gmailSync.retryUntil = serverRetryAt;
      } else if (payload?.retryAfterMs && payload.retryAfterMs > 0) {
        gmailSync.retryUntil = Date.now() + payload.retryAfterMs;
      }
      if (!ok || (payload?.errors ?? 0) > 0 || payload?.retryAt) {
        await refreshGmailSyncHealth(true);
      }
      return payload?.imported ?? 0;
    } catch {
      // Keep the Inbox usable if the health read or sync is temporarily unavailable.
      return 0;
    } finally {
      gmailSync.inFlight = false;
    }
  }, [gmailOAuthConnected, gmailSync, refreshGmailSyncHealth, mailGmail]);

  const refreshInboxInBackground = useCallback(async (passive = false) => {
    if (!active || document.visibilityState === "hidden") return;
    const imported = await syncGmailInboxInBackground();
    if (!gmailSync.active) return;
    loadInboxRef.current({ background: true, passive: passive && imported === 0 });
    clearCachedInboxLabels(manager.userId);
    loadCategoriesRef.current?.();
  }, [active, gmailSync, loadInboxRef, manager.userId, syncGmailInboxInBackground]);

  useEffect(() => {
    if (!active || !gmailOAuthConnected || document.visibilityState !== "visible") return;
    void syncGmailInboxInBackground().then((imported) => {
      if (imported > 0 && gmailSync.active) loadInboxRef.current({ background: true });
    });
  }, [active, gmailOAuthConnected, gmailSync, loadInboxRef, syncGmailInboxInBackground]);

  useEffect(() => {
    if (active) void loadCategories();
  }, [active, loadCategories]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!inboxPreferencesReady) return;
    setParams({
      workflow: legacyMailbox && !requestedMailbox ? [legacyMailbox] : statusSelection.filter(value => !value.startsWith("!")),
      excludeWorkflow: statusSelection.filter(value => value.startsWith("!")).map(value => value.slice(1)),
      mailView: null,
      view: null,
      action: null,
      priority: priorityFilter,
      flag: flagFilter,
      flagged: flaggedOnly ? "true" : null,
      unread: unreadOnly ? "true" : null,
      category: categoryFilter,
      q: searchQuery,
      sort: sortOrder === "newest" ? null : sortOrder,
      label: null,
    });
  }, [
    inboxPreferencesReady,
    legacyMailbox,
    requestedMailbox,
    statusSelection,
    priorityFilter,
    flagFilter,
    flaggedOnly,
    unreadOnly,
    categoryFilter,
    searchQuery,
    sortOrder,
    setParams,
  ]);

  useEffect(() => {
    if (initialFiltersFromUrl) { setInboxPreferencesReady(true); return; }
    const saved = readChipSelections(mailAccountFilterKey);
    if (saved?.categoryDefaultsMigrated) {
      setStatusSelection(visibleInboxSelection(saved.statuses));
      setCategoryFilter(saved.categories);
      setInboxPreferencesReady(true);
      return;
    }
    let cancelled = false;
    const preferences = !saved && !mailAccountFilterKey ? takeInboxPreferences(transport, manager.userId) : undefined;
    const loadCategorySettings = () => loadInboxCategorySettings(transport, manager.userId).catch(() => null);
    const categorySettings = preferences?.includesFirstPage ? undefined : loadCategorySettings();
    void Promise.resolve(preferences?.result)
      .then(async startup => {
        if (cancelled) return;
        const migratedCategories = !saved && !categoryFilter.length ? startup?.migratedCategories : undefined;
        const labels = migratedCategories ? null : await (categorySettings ?? loadCategorySettings());
        if (cancelled || readChipSelections(mailAccountFilterKey)?.categoryDefaultsMigrated) return;
        const persisted = splitPersistedInboxFilters(startup?.filters ?? []);
        const statuses = saved?.statuses ?? (statusSelection.length ? statusSelection : persisted.workflows);
        const existingCategories = saved?.categories ?? (categoryFilter.length ? categoryFilter : persisted.categories);
        const categories = migratedCategories ?? (labels ? importLegacyInboxExclusions(existingCategories, labels) : existingCategories);
        if (migratedCategories || labels) saveInboxChipSelections(manager.userId, mailAccountFilterKey, statuses, categories);
        const workflows = resolveInboxStatusSelection(statuses);
        acceptStartupPage({
          ...activeInboxQueryRef.current,
          workflows,
          category: resolveInboxCategorySelection(workflows, categories),
        }, startup?.firstPage);
        setStatusSelection(visibleInboxSelection(statuses));
        setCategoryFilter(categories);
      })
      .finally(() => {
        if (!cancelled) setInboxPreferencesReady(true);
      });
    return () => { cancelled = true; preferences?.cancel(); };
  // The account picker restores selections when changing account scope.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFiltersFromUrl, manager.userId]);

  useEffect(() => {
    setBulkSelection({ mode: "ids", ids: new Set() });
    setBulkSelectionAnchorId(null);
  }, [activeInboxQuery]);

  useInboxRealtime(manager.userId, true, {
    ignoreMessage: messageId => {
      const now = Date.now();
      for (const [id, expiresAt] of locallyReconciledMessageEventsRef.current) {
        if (expiresAt <= now) locallyReconciledMessageEventsRef.current.delete(id);
      }
      return pendingPinMessageIdsRef.current.has(messageId) || (locallyReconciledMessageEventsRef.current.get(messageId) ?? 0) > now;
    },
    invalidate: messageChanged => {
      if (!active) return;
      clearInboxCache(); loadCategoriesRef.current();
      if (messageChanged) noteExternalMessageChange();
    },
    refresh: () => {
      if (active) void loadInboxRef.current({ background: true });
      else void refreshNavigationCounts().catch(() => undefined);
    },
    connectionChanged: setInboxRealtimeConnected,
    // The fallback visibility handler below already refreshes on return.
    refreshOnVisibility: false,
  });

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    // Realtime handles normal updates. Retain the short Inbox fallback when
    // Realtime is down or Gmail needs browser-assisted recovery.
    const gmailNeedsFallback = gmailOAuthConnected && !gmailSyncHealth?.preferPush;
    const pollMs = gmailNeedsFallback || !inboxRealtimeConnected ? 15_000 : 60_000;
    const idlePollMs = gmailNeedsFallback || !inboxRealtimeConnected ? pollMs : 120_000;
    let stopPolling: (() => void) | undefined;
    const tick = (passive = true) => {
      if (document.visibilityState === "hidden") return;
      if (active) void refreshInboxInBackground(passive);
      else void refreshNavigationCounts().catch(() => undefined);
    };
    const arm = () => {
      stopPolling?.();
      stopPolling = startVisiblePolling(pollMs, idlePollMs, tick, () => tick(false));
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        tick(false);
        arm();
      } else {
        stopPolling?.();
        stopPolling = undefined;
      }
    };
    if (document.visibilityState === "visible") arm();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopPolling?.();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [active, gmailOAuthConnected, gmailSyncHealth?.preferPush, inboxRealtimeConnected, manager.userId, refreshInboxInBackground, refreshNavigationCounts]);

  const visibleMessages = displayedInboxPage?.messages ?? [];
  function handleInboxDeliverySelection(id: string, event: ReactMouseEvent) {
    const copy = visibleMessages.find(message => message.id === id);
    if (copy) handleInboxMessageSelection(copy, event);
    else {
      setSelectedInboxMessageId(id);
      setParams({ message: id });
    }
  }
  function inboxMarkerSource(message: InboxMessageListItem, command: EmailMessageCommand) {
    if (command !== "unpin") return message;
    return visibleMessages.find(copy => copy.isPinned &&
      (copy.id === message.id || message.deliveryCopies?.some(delivery => delivery.id === copy.id))) ?? message;
  }
  const groupedVisibleMessages = useMemo(() => groupEmailDeliveries(displayedInboxPage?.messages ?? []), [displayedInboxPage?.messages]);
  const pinnedMessages = groupedVisibleMessages.filter(
    (message) => message.isPinned === true,
  );
  const unpinnedMessages = groupedVisibleMessages.filter(
    (message) => message.isPinned !== true,
  );
  const effectiveMailStatuses = mailStatusFilter;
  const matchingMessageCount = displayedInboxPage
    ? effectiveMailStatuses.reduce(
        (total, workflow) => total + displayedInboxPage.counts[workflow],
        0,
      )
    : visibleMessages.length;
  const trashCount = displayedInboxPage?.counts.trash ?? 0;
  const selectedBulkCount =
    bulkSelection.mode === "query"
      ? Math.max(0, matchingMessageCount - bulkSelection.excludedIds.size)
      : bulkSelection.ids.size;
  const isBulkMessageSelected = (messageId: string) => bulkSelectionIncludes(bulkSelection, messageId);
  // On desktop the mail status and category list sits in the sidebar under Inbox.
  const sidebarInboxSlot = useSidebarInboxSlot();
  const sidebarFolders = active && mailboxView === "inbox" ? sidebarInboxSlot : null;
  /** A dragged row carries the whole selection when it is part of it, otherwise only itself. */
  const startMessageDrag = (message: InboxMessageListItem, event: React.DragEvent<HTMLElement>) => {
    const ids = isBulkMessageSelected(message.id) && bulkSelection.mode === "ids" && bulkSelection.ids.size > 0
      ? Array.from(bulkSelection.ids) : [message.id];
    event.dataTransfer.setData(INBOX_MESSAGE_DRAG_TYPE, JSON.stringify(ids));
    event.dataTransfer.effectAllowed = "copy";
  };
  function openCategoryManager(returnFocusTarget: HTMLButtonElement, manageCategory?: string) {
    manageCategoriesButtonRef.current = returnFocusTarget;
    const next = new URLSearchParams(searchParams.toString());
    next.set("manage", "categories");
    next.delete("refine");
    next.delete("categoryPicker");
    next.delete("manageCategory");
    next.delete("manageRule");
    next.delete("manageView");
    next.delete("ruleMatch");
    next.delete("ruleValue");
    if (manageCategory) next.set("manageCategory", manageCategory);
    navigateClient(`${pathname}?${next.toString()}`, {
      replace: refineOpen,
      state: null,
    });
  }
  const addDroppedMessagesToCategory = async (label: EmailLabelWithCounts, messageIds: string[]) => {
    try {
      const result = await mailMessages.runBulkMessageAction({ action: "add_category", messageIds: messageIds.slice(0, 100), labelId: label.id });
      const updated = result.updatedCount ?? result.updated?.length ?? 0;
      toast({ tone: result.errors?.length ? "warning" : "success", body: tInboxFilters("addedToCategory", { count: updated, name: label.name }), durationMs: 4000 });
      clearInboxCache();
      void loadInbox({ background: true });
      refreshCategoryCounts();
    } catch (error) {
      toast({ tone: "error", body: error instanceof Error ? error.message : String(error), durationMs: 6000 });
    }
  };
  // Bulk Mute: offered when every selected row can be muted; Unmute when every one is already muted.
  const bulkSelectedMessages = bulkSelection.mode === "ids"
    ? visibleMessages.filter(message => bulkSelection.ids.has(message.id))
    : [];
  const bulkMuteAction = bulkSelection.mode === "ids" && bulkSelectedMessages.length > 0 && bulkSelectedMessages.length === bulkSelection.ids.size &&
    bulkSelectedMessages.every(canToggleInboxMute)
    ? bulkSelectedMessages.every(message => message.mutedAt) ? "unmute" as const : "mute" as const
    : undefined;
  const selectedMessageId = selectedInboxMessageId;
  const visibleSelectedMessage =
    visibleMessages.find((message) => message.id === selectedMessageId) ?? null;
  const explicitlySelectedMessage =
    visibleSelectedMessage ??
    (deepLinkedInboxMessage?.id === selectedMessageId
      ? deepLinkedInboxMessage
      : null);
  const selectedMessage =
    explicitlySelectedMessage ?? (mailboxChanged ? null : visibleMessages[0]) ?? null;
  const compactMessageOpen = Boolean(
    selectedMessageId && explicitlySelectedMessage,
  );
  const longPressActionModel = longPressMessage
    ? getEmailMessageActionModelV2(
        longPressMessage,
        getMessageTriage(longPressMessage),
      )
    : null;
  const longPressForwardAction = longPressActionModel?.supportActions.find(
    (action) => action.kind === "forward",
  );
  // Reply all is offered only when someone besides the sender and the owner's own addresses is on the email.
  const longPressReplyAllAvailable = Boolean(
    longPressMessage &&
    longPressActionModel?.replyActions.some((action) => action.kind === "manual_reply") &&
    (() => {
      const excluded = new Set(
        [longPressMessage.fromEmail, ...replyExcludedEmails, ...(longPressMessage.bcc ?? [])]
          .map((email) => (email ?? "").trim().toLowerCase())
          .filter(Boolean),
      );
      return toComposeRecipients([...(longPressMessage.recipients ?? []), ...(longPressMessage.cc ?? [])])
        .some((recipient) => !excluded.has(recipient.email));
    })(),
  );
  const longPressMoreAvailable = Boolean(
    longPressActionModel?.detailsAction ||
    longPressActionModel?.dangerActions.length,
  );
  useLayoutEffect(() => {
    const menu = longPressSheetRef.current;
    if (!menu || !contextPosition) return;
    const positionMenu = () => {
      const edge = 8;
      const { width, height } = menu.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const { x, y } = contextPosition;
      const preferredTop = y + height + edge <= clientHeight ? y : y - height;
      menu.style.left = `${Math.max(edge, Math.min(x, clientWidth - width - edge))}px`;
      menu.style.top = `${Math.max(edge, Math.min(preferredTop, clientHeight - height - edge))}px`;
    };
    positionMenu();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(positionMenu);
    observer?.observe(menu);
    window.addEventListener("resize", positionMenu);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", positionMenu);
    };
  }, [contextPosition]);

  useEffect(() => {
    if (!longPressMessage) return undefined;
    const focusTimer = window.setTimeout(
      () =>
        longPressSheetRef.current
          ?.querySelector<HTMLButtonElement>("button:not([disabled])")
          ?.focus(),
      0,
    );
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeLongPressActionSheet();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [longPressMessage, contextPosition?.statusOnly]);

  useEffect(() => {
    const syncMessageFromHistory = () => {
      const messageIdFromUrl = new URL(window.location.href).searchParams.get(
        "message",
      );
      if (
        !messageIdFromUrl &&
        selectedInboxMessageId &&
        isCompactInboxViewport()
      ) {
        shouldRestoreMessageFocusRef.current = true;
      }
      setSelectedInboxMessageId(messageIdFromUrl);
    };
    return subscribeClientNavigation(syncMessageFromHistory);
  }, [selectedInboxMessageId]);

  useEffect(() => {
    if (!compactMessageOpen || !pathname || !isCompactInboxViewport()) {
      return;
    }
    if (window.history.state?.albarqueOverlay === "inbox-message") {
      return;
    }

    const parentHref = inboxMessageReturnHref();
    const detailHref = `${pathname}${window.location.search}`;
    window.history.replaceState(window.history.state, "", parentHref);
    navigateClient(detailHref, {
      state: {
        ...(window.history.state && typeof window.history.state === "object"
          ? window.history.state
          : {}),
        albarqueOverlay: "inbox-message",
        inboxMessageReturnHref: parentHref,
      },
    });
  }, [compactMessageOpen, inboxMessageReturnHref, pathname]);

  const setupInbox = useMemo(
    () => buildFallbackInboxItems(mailAccountFilter.length ? manager.workspace.emailMessages.filter(message => message.accountId && mailAccountFilter.includes(message.accountId)) : manager.workspace.emailMessages),
    [manager.workspace.emailMessages, mailAccountFilter],
  );
  const setupVisibleMessages = setupInbox.messages;
  const totalInboxCount = Object.values(
    displayedInboxPage?.counts ?? emptyInboxCounts(),
  ).reduce((sum, count) => sum + count, 0);
  const availableLabels = useMemo(() => availableInboxLabels(categoryLabels, displayedInboxPage?.messages ?? []), [displayedInboxPage?.messages, categoryLabels]);
  const bulkCategoryOptions = useMemo(() => availableLabels.filter(label => label.kind === "custom").map(label => ({ id: label.id, name: label.name })), [availableLabels]);

  const emailConnected = hasConnectedEmailConnector(manager.workspace) || hasCanonicalMail;
  const usesForwarding = usesMailForwarding(manager.workspace);
  const forwardingVerified =
    usesForwarding && manager.workspace.emailRoute?.forwardingVerified === true;
  const hasFallbackInboxData = setupInbox.messages.length > 0;
  const hasInboxData =
    inboxPageHasRemoteData &&
    (totalInboxCount > 0 || visibleMessages.length > 0);
  const hasInboxCount = inboxPageHasRemoteData && totalInboxCount > 0;
  const showInboxShell = mailSetupReady || hasInboxData;
  const inboxAwaitingFirstLoad = mailSetupReady && !inboxFirstLoadComplete &&
    !(inboxPageHasRemoteData && (displayedInboxPage?.messages.length || displayedInboxPage?.countsExact));
  const loadingInboxLabel = localizedCopy(mailLocale, "Loading Inbox", "正在加载收件箱", "受信トレイを読み込み中");
  const loadingInboxText = localizedCopy(mailLocale, "Loading Inbox...", "正在加载收件箱…", "受信トレイを読み込み中…");
  const confirmationReceived = Boolean(manager.emailForwardingConfirmation);
  const hasForwardedMailBeforeVerification =
    usesForwarding &&
    !forwardingVerified &&
    (hasInboxData || hasFallbackInboxData);

  useEffect(() => {
    if (!selectedMessageId || visibleSelectedMessage) {
      setDeepLinkedInboxMessage(null);
      return undefined;
    }
    const controller = new AbortController();
    const loadMessage = (signal: AbortSignal) => email.message(selectedMessageId, {
      request: "Could not load the selected email.",
      missingMessage: "Could not load the selected email.",
    }, { signal });
    const request = loadClientResource<InboxMessageDetail>(
      manager.userId, `email-message-detail:${selectedMessageId}`, loadMessage,
      { signal: controller.signal },
    );
    void request
      .then((message) => {
        if (!controller.signal.aborted && message.id === selectedMessageId) {
          setDeepLinkedInboxMessage(message);
        }
      })
      .catch((error) => {
        if (
          !controller.signal.aborted &&
          !(error instanceof DOMException && error.name === "AbortError")
        ) {
          setDeepLinkedInboxMessage(null);
        }
      });
    return () => controller.abort();
  }, [manager.userId, selectedMessageId, visibleSelectedMessage, email]);

  // The phone reader pushes its own history entry when it opens, so leaving it
  // pops that entry (same as the system Back gesture) instead of stacking a new one.
  const closeCompactMessage = useCallback(() => {
    shouldRestoreMessageFocusRef.current = true;
    if (window.history.state?.albarqueOverlay === "inbox-message") {
      window.history.back();
      return;
    }
    setSelectedInboxMessageId(null);
    setParams({ message: null });
  }, [setParams]);

  useEffect(() => {
    if (
      !compactMessageOpen ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function" ||
      !window.matchMedia("(max-width: 900px)").matches
    )
      return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeCompactMessage();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [compactMessageOpen, closeCompactMessage]);

  useEffect(() => {
    if (compactMessageOpen || !shouldRestoreMessageFocusRef.current)
      return undefined;
    shouldRestoreMessageFocusRef.current = false;
    const focusTimer = window.setTimeout(
      () => messageReturnFocusRef.current?.focus(),
      0,
    );
    return () => window.clearTimeout(focusTimer);
  }, [compactMessageOpen]);

  const prefetchChipSelection = (statuses: string[], categories: string[]) => {
    if (!active || !mailSetupReady || !inboxPreferencesReady || !inboxFirstLoadComplete || foregroundLoading.current !== null) return;
    const query = inboxQueryForChipSelections(activeInboxQuery, statuses, categories);
    if (inboxCacheKey(query) !== activeInboxQueryKey) void prefetchInboxPage(query);
  };

  const staleSetupRefreshRef = useRef(false);

  useEffect(() => {
    if (
      !usesForwarding ||
      forwardingVerified ||
      !hasInboxData ||
      staleSetupRefreshRef.current
    )
      return;
    staleSetupRefreshRef.current = true;
    void refreshEmailSetupState();
  }, [
    usesForwarding,
    forwardingVerified,
    hasInboxData,
    refreshEmailSetupState,
  ]);

  useEffect(() => {
    if (
      !active || mailboxView !== "inbox" ||
      !mailSetupReady || !inboxPreferencesReady || !inboxFirstLoadComplete || inboxLoading
    ) return undefined;
    let cancelled = false;
    const cancelIdle = scheduleInboxIdle(() => {
      void (async () => {
        for (const query of candidateInboxPrefetchQueries(activeInboxQuery, statusSelection, categoryFilter, categoryLabels)) {
          if (cancelled || foregroundLoading.current !== null) break;
          await prefetchInboxPage(query);
        }
      })();
    });
    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [
    active,
    activeInboxQuery,
    categoryFilter,
    categoryLabels,
    foregroundLoading,
    inboxFirstLoadComplete,
    inboxLoading,
    inboxPreferencesReady,
    mailboxView,
    mailSetupReady,
    prefetchInboxPage,
    statusSelection,
  ]);

  // Direct links can select a message that exists in no loaded Inbox page.
  // Reconcile that projection and its reusable detail cache alongside the pages.
  function updateSelectedMessageDrafts(
    update: (message: InboxMessageDetail) => InboxMessageDetail,
    messageId = selectedMessage?.id,
  ) {
    if (!messageId) return;
    const reconcile = (current: InboxMessageDetail) => reconcileMessageDrafts(current, update);
    updateClientResource<InboxMessageDetail>(manager.userId,
      `email-message-detail:${messageId}`, reconcile);
    setDeepLinkedInboxMessage(current => current?.id === messageId ? reconcile(current) : current);
  }

  function mergeSavedEmailDraft(messageId: string, draft: PendingEmailDraft) {
    updateSelectedMessageDrafts(message => withInboxMessageDraft(message, draft), messageId);
    inboxPageStore.applyPageTransform((page) => ({
      ...page,
      messages: page.messages.map((message) => message.id === messageId ? withInboxMessageDraft(message, draft) : message),
    }));
    manager.updateWorkspaceState((current) => ({
      ...current,
      emailDrafts: [
        draft,
        ...current.emailDrafts.filter((item) => item.id !== draft.id),
      ],
      emailMessages: current.emailMessages.map((message) =>
        message.id === messageId
          ? withInboxMessageDraft(message, draft)
          : message,
      ),
    }));
  }

  function adjustCategoryUnreadCounts(message: InboxMessageListItem, delta: number) {
    setCategoryLabels(labels => adjustCategoryUnread(labels, message, delta));
  }

  // Stateless over `readState`, so it is rebuilt each render around the current closures.
  const readChanges = createInboxReadChanges({
    readState,
    fenceCaches: fenceReadCaches,
    reconcilePages: reconcileReadStateInPages,
    refresh: () => { void loadInboxRef.current({ background: true }); },
    refreshCategoryCounts,
    adjustCategoryUnread: adjustCategoryUnreadCounts,
    holdRealtimeEcho: messageId => { locallyReconciledMessageEventsRef.current.set(messageId, Date.now() + 5_000); },
    releaseRealtimeEcho: messageId => { locallyReconciledMessageEventsRef.current.delete(messageId); },
    saveOpened: mailMessages.markEmailMessageOpened,
    saveReadState: (action, messageIds) => mailMessages.runBulkMessageAction({ action, messageIds }),
    reportOpenFailed: () => toast({ tone: "error", body: "Could not mark email as read. Try opening it again.", durationMs: 6000 }),
    retainOpenedKey: () => (unreadOnly ? activeInboxQueryKey : null),
  });
  const changeMessageReadState = readChanges.change;
  const markMessageOpened = readChanges.open;

  function optimisticRemovalSnapshot() {
    return {
      ...inboxPageStore.snapshot(),
      bulkSelection: cloneInboxBulkSelection(bulkSelection),
      selectedId: selectedInboxMessageId,
    };
  }

  function restoreOptimisticRemoval(
    snapshot: ReturnType<typeof optimisticRemovalSnapshot>,
  ) {
    if (!readState.active) return;
    if (!inboxPageStore.restore(snapshot)) {
      loadInboxRef.current({ background: true });
      refreshCategoryCounts();
      return;
    }
    setSelectedInboxMessageId(snapshot.selectedId);
    setBulkSelection(cloneInboxBulkSelection(snapshot.bulkSelection));
    setParams({ message: snapshot.selectedId });
  }

  function optimisticallyRemoveMessages(messageIds: string[]) {
    const removedIds = new Set(messageIds);
    const snapshot = optimisticRemovalSnapshot();
    inboxPageStore.removeMessages(messageIds);
    setBulkSelection((current) => {
      if (current.mode === "query") return current;
      const ids = new Set(current.ids);
      for (const id of removedIds) ids.delete(id);
      return { mode: "ids", ids };
    });
    const nextSelectedId = selectionAfterRemoval(snapshot.page.messages, snapshot.selectedId, removedIds);
    if (nextSelectedId !== snapshot.selectedId) {
      setSelectedInboxMessageId(nextSelectedId);
      setParams({ message: nextSelectedId });
    }
    return snapshot;
  }

  function mailStatusChangeLeavesActiveScope(targetMailStatus: MailStatus) {
    return (
      !mailStatusFilter.includes(targetMailStatus === "waiting" ? "fyi" : targetMailStatus)
    );
  }

  function optimisticallyApplyMarkerCommand(
    message: InboxMessageListItem,
    command: Extract<EmailMessageCommand, "flag" | "unflag" | "pin" | "unpin">,
  ) {
    const snapshot = command === "pin" || command === "unpin" ? null : optimisticRemovalSnapshot();
    const removeFromFlaggedView =
      command === "unflag" && activeInboxQuery.flagged;

    cancelPagination();
    inboxPageStore.applyMarkerCommand(message, command);

    if (removeFromFlaggedView && snapshot?.selectedId === message.id) {
      const nextSelectedId = neighbourSelection(snapshot.page.messages, message.id);
      setSelectedInboxMessageId(nextSelectedId);
      setParams({ message: nextSelectedId });
    }
    return snapshot;
  }

  /** Snoozes the conversation until a time, or unsnoozes it with null. Never mirrored to the provider. */
  async function snoozeInboxMessage(message: InboxMessageListItem, until: string | null) {
    const leavesView = until ? !snoozedView : snoozedView;
    const snapshot = leavesView ? optimisticallyRemoveMessages([message.id]) : null;
    try {
      const payload = await mailMessages.runEmailMessageCommand<InboxMessageListItem>(
        message.id, until ? "snooze" : "unsnooze", undefined, "Could not update snooze.", undefined, until ?? undefined,
      );
      if (!payload.message) throw new Error(payload.error ?? "Could not update snooze.");
      clearInboxCache();
      void loadInbox({ background: true });
      return payload.message;
    } catch (error) {
      if (snapshot) restoreOptimisticRemoval(snapshot);
      throw error;
    }
  }

  /**
   * Mutes or unmutes the whole conversation; the command defaults to the toggle for this message.
   * Muting an Inbox conversation archives it, so it leaves Inbox views at once. This is the
   * command for the `m` shortcut.
   */
  async function muteInboxMessage(message: InboxMessageListItem, command: InboxMuteCommand = inboxMuteCommandFor(message)) {
    const leavesView = command === "unmute" ? mutedView : inboxMuteArchives(message, command) && mailStatusChangeLeavesActiveScope("done");
    const snapshot = leavesView ? optimisticallyRemoveMessages([message.id]) : null;
    try {
      const updated = await runInboxMuteCommand(mailMessages.runEmailMessageCommand<InboxMessageListItem>, message, command);
      clearInboxCache();
      void loadInbox({ background: true });
      return updated;
    } catch (error) {
      if (snapshot) restoreOptimisticRemoval(snapshot);
      throw error;
    }
  }

  const [snoozeTarget, setSnoozeTarget] = useState<InboxMessageListItem | "bulk" | null>(null);
  const [snoozeBusy, setSnoozeBusy] = useState(false);
  async function submitSnoozeTarget(until: string) {
    const target = snoozeTarget;
    if (!target) return;
    setSnoozeBusy(true);
    try {
      if (target === "bulk") await runBulkAction("snooze", { until });
      else {
        await snoozeInboxMessage(target, until);
        toast({
          tone: "success", body: tSnooze("snoozed", { time: snoozeReturnLabel(until, mailLocale) }), durationMs: 6000,
          actions: [{ label: tSnooze("undo"), onClick: async () => { await snoozeInboxMessage(target, null); } }],
        });
      }
      setSnoozeTarget(null);
    } catch (error) {
      toast({ tone: "error", body: error instanceof Error ? error.message : String(error), durationMs: 6000 });
    } finally {
      setSnoozeBusy(false);
    }
  }

  // Stateless over the workspace, so it is rebuilt each render around the current closures.
  const triageSaves = createInboxTriageSaves({
    save: manager.updateEmailMessageTriage,
    clearCache: clearInboxCache,
    reloadInBackground: () => { void loadInbox({ background: true }); },
    mergeSavedLabels: (message, saved) => {
      const reconcile = <T extends InboxMessageListItem>(current: T): T => reconcileSavedLabels(current, saved);
      inboxPageStore.applyPageTransform((page) => ({
        ...page,
        messages: page.messages.map((current) => current.id === message.id ? reconcile(current) : current),
      }));
      updateClientResource<InboxMessageDetail>(manager.userId, `email-message-detail:${message.id}`, reconcile);
      setDeepLinkedInboxMessage((current) => current?.id === message.id ? reconcile(current) : current);
    },
    categoryFilterActive: () => activeInboxQuery.category.length > 0,
  });
  const saveMessageTriage = triageSaves.save;

  // Stateless over `readState`, so it is rebuilt each render around the current closures.
  const messageCommands = createInboxMessageCommands<ReturnType<typeof optimisticRemovalSnapshot>>({
    readState,
    isPinPending: messageId => pendingPinMessageIdsRef.current.has(messageId),
    setPinPending: setPinMutationPending,
    captureLayout: captureInboxListLayout,
    applyMarker: optimisticallyApplyMarkerCommand,
    removeMessages: optimisticallyRemoveMessages,
    restore: restoreOptimisticRemoval,
    restorePin: message => inboxPageStore.restorePin(message),
    statusLeavesView: mailStatusChangeLeavesActiveScope,
    send: (message, command, statusSource) => runInboxCommand(mailMessages, message, command, statusSource),
    holdRealtimeEcho: messageId => { locallyReconciledMessageEventsRef.current.set(messageId, Date.now() + 5_000); },
    reconcileMarker: reconcileMarkerMessage,
    mergeStatusResult: (message, saved, headId) => {
      const reconcile = <T extends InboxMessageListItem>(current: T): T => reconcileCommandResult(current, saved, headId);
      inboxPageStore.applyPageTransform((page) => ({
        ...page,
        messages: page.messages.map((current) => current.id === headId ? reconcile(current) : current),
      }));
      updateClientResource<InboxMessageDetail>(manager.userId, `email-message-detail:${message.id}`, reconcile);
      setDeepLinkedInboxMessage((current) => current?.id === message.id ? reconcile(current) : current);
    },
    clearCache: clearInboxCache,
    reloadInBackground: () => { void loadInbox({ background: true }); },
  });
  const runOptimisticInboxCommand = messageCommands.run;

  // Keyboard shortcuts. The keymap in inbox-shortcuts.ts is pure; these handlers call what the buttons call.
  // A handler returns false when it cannot act, which leaves the key alone.
  const [shortcutsEnabled] = useKeyboardShortcutsEnabled();
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [keyboardCursorId, setKeyboardCursorId] = useState<string | null>(null);
  const orderedListMessages = [...pinnedMessages, ...unpinnedMessages];
  const keyboardCursorMessage = orderedListMessages.find(message => message.id === keyboardCursorId) ?? null;
  /** Phone-width list with no message open: j/k move a cursor and Enter/o open it. */
  const listOnlyLayout = () => isCompactInboxViewport() && !compactMessageOpen;
  function shortcutTarget() {
    if (outboundView) return null;
    return listOnlyLayout() ? keyboardCursorMessage : selectedMessage;
  }
  /** Single-conversation actions stand down while rows are checked; the bulk bar acts on those. */
  function singleShortcutTarget() {
    return selectedBulkCount > 0 ? null : shortcutTarget();
  }
  function shortcutRowButton(messageId: string) {
    return document.getElementById(inboxRowDomId(messageId))?.querySelector<HTMLElement>("button") ?? null;
  }
  function moveShortcutCursor(step: 1 | -1) {
    if (outboundView) return false;
    const listOnly = listOnlyLayout();
    const currentId = listOnly ? keyboardCursorId : selectedMessage?.id;
    const nextId = adjacentConversationId(orderedListMessages.map(message => message.id), currentId, step);
    const next = orderedListMessages.find(message => message.id === nextId);
    if (!next) return false;
    setKeyboardCursorId(next.id);
    const row = shortcutRowButton(next.id);
    if (listOnly) { row?.focus(); return; }
    row?.scrollIntoView?.({ block: "nearest" });
    if (next.id !== selectedMessage?.id) openInboxMessage(next, row ?? document.body);
  }
  /**
   * Single-conversation shortcuts never run a command themselves. Like the phone row menu, they ask the
   * reading pane to run its own toolbar or menu item, so toasts, Undo and availability stay identical.
   */
  function requestReadingPaneAction(action: CompactInboxAction, command?: EmailMessageCommand, offered?: (message: InboxMessageListItem) => boolean) {
    const target = singleShortcutTarget();
    if (!target || (offered && !offered(target))) return false;
    setPendingCompactInboxAction({ action, command, messageId: target.id });
    if (target.id !== selectedInboxMessageId) openInboxMessage(target, shortcutRowButton(target.id) ?? document.body);
  }
  /** Whether the reading pane's Move or danger menu offers this command for the conversation. */
  function readingPaneOffers(group: "moveActions" | "dangerActions", command: EmailMessageCommand) {
    return (message: InboxMessageListItem) =>
      getEmailMessageActionModelV2(message, getMessageTriage(message))[group].some(action => action.command === command);
  }
  const shortcutHandlers: InboxShortcutHandlers = {
    next: () => moveShortcutCursor(1),
    previous: () => moveShortcutCursor(-1),
    open: () => {
      if (outboundView || !listOnlyLayout() || !keyboardCursorMessage) return false;
      openInboxMessage(keyboardCursorMessage, shortcutRowButton(keyboardCursorMessage.id) ?? document.body);
    },
    archive: () => requestReadingPaneAction("move", "archive", readingPaneOffers("moveActions", "archive")),
    trash: () => requestReadingPaneAction("danger", "mark_trash", readingPaneOffers("dangerActions", "mark_trash")),
    spam: () => requestReadingPaneAction("danger", "mark_spam", readingPaneOffers("dangerActions", "mark_spam")),
    flag: () => requestReadingPaneAction("flag"),
    markRead: () => requestReadingPaneAction("read_state", undefined, message => message.isUnread === true),
    markUnread: () => requestReadingPaneAction("read_state", undefined, message => message.isUnread !== true),
    snooze: () => requestReadingPaneAction("snooze", undefined, message =>
      message.triage?.disposition === "inbox" && !isSnoozed(message.snoozedUntil) && message.isPinned !== true && !message.mutedAt),
    // The reading pane answers a "mute" request with its own More → Mute or Unmute item.
    mute: () => requestReadingPaneAction("mute", undefined, canToggleInboxMute),
    reply: () => requestReadingPaneAction("reply"),
    replyAll: () => requestReadingPaneAction("reply_all"),
    forward: () => requestReadingPaneAction("forward"),
    compose: () => {
      if (!emailConnected) return false;
      setComposeOpen(true);
    },
    select: () => {
      const target = shortcutTarget();
      if (!target) return false;
      toggleBulkSelection(target.id, null);
    },
    search: () => {
      const input = document.querySelector<HTMLInputElement>('.om-inbox-main-scroll input[type="search"]');
      if (!input) return false;
      input.focus();
      input.select();
    },
    help: () => setShortcutHelpOpen(true),
  };
  useInboxShortcuts(shortcutHandlers, shortcutsEnabled && active);
  /** The row j/k last reached, for the listbox's aria-activedescendant. */
  const shortcutActiveRowId = (listOnlyLayout() ? keyboardCursorMessage : orderedListMessages.find(message => message.id === selectedMessage?.id))?.id;

  function toggleAllMatchingMessages(checked: boolean) {
    setBulkSelection(
      checked
        ? { mode: "query", excludedIds: new Set() }
        : { mode: "ids", ids: new Set() },
    );
  }

  function openInboxMessage(
    message: InboxMessageListItem,
    sourceElement: HTMLElement,
  ) {
    messageReturnFocusRef.current = sourceElement;
    setSelectedInboxMessageId(message.id);
    setBulkSelectionAnchorId(message.id);
    if (isCompactInboxViewport()) {
      const returnHref = inboxMessageReturnHref();
      setParams(
        { message: message.id },
        {
          replace: false,
          state: {
            ...(window.history.state && typeof window.history.state === "object"
              ? window.history.state
              : {}),
            albarqueOverlay: "inbox-message",
            inboxMessageReturnHref: returnHref,
          },
        },
      );
    } else {
      setParams({ message: message.id });
    }
    markMessageOpened(message);
  }

  function closeLongPressActionSheet() {
    setLongPressMessage(null);
    setContextPosition(null);
    window.setTimeout(() => longPressTriggerRef.current?.focus(), 0);
  }

  function handleInboxMessageLongPress(
    message: InboxMessageListItem,
    sourceElement: HTMLElement,
    position?: { x: number; y: number },
  ) {
    setContextPosition(position ?? null);
    longPressTriggerRef.current = sourceElement;
    setLongPressMessage(message);
  }

  function continueCompactInboxAction(action: CompactInboxAction, command?: EmailMessageCommand) {
    if (!longPressMessage) return;
    const message = longPressMessage;
    setLongPressMessage(null);
    setContextPosition(null);
    setBulkSelection({ mode: "ids", ids: new Set() });
    setPendingCompactInboxAction({ action, command, messageId: message.id });
    openInboxMessage(message, longPressTriggerRef.current ?? document.body);
  }

  /**
   * Checks or unchecks one row for bulk actions: Ctrl/Cmd-click and the x shortcut. `seedId`, the open
   * conversation when a Ctrl-click selection starts, is checked too.
   */
  function toggleBulkSelection(messageId: string, seedId: string | null) {
    modifierSelectionStarted.current = true;
    setBulkSelection(current => {
      if (current.mode === "query") {
        const excludedIds = new Set(current.excludedIds);
        if (!excludedIds.delete(messageId)) excludedIds.add(messageId);
        return { mode: "query", excludedIds };
      }
      const ids = new Set(current.ids);
      if (seedId && !ids.size) ids.add(seedId);
      if (!ids.delete(messageId)) ids.add(messageId);
      return { mode: "ids", ids };
    });
    setBulkSelectionAnchorId(messageId);
  }

  function handleInboxMessageSelection(
    message: InboxMessageListItem,
    event: ReactMouseEvent,
  ) {
    const toggle = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      modifierSelectionStarted.current = true;
      const ordered = [...pinnedMessages, ...unpinnedMessages];
      const anchor = ordered.findIndex(item => item.id === (bulkSelectionAnchorId ?? selectedMessage?.id));
      const target = ordered.findIndex(item => item.id === message.id);
      const range = anchor < 0 || target < 0
        ? [message]
        : ordered.slice(Math.min(anchor, target), Math.max(anchor, target) + 1);
      setBulkSelection(current => {
        if (toggle && current.mode === "query") {
          const excludedIds = new Set(current.excludedIds);
          for (const item of range) excludedIds.delete(item.id);
          return { mode: "query", excludedIds };
        }
        const ids = new Set(toggle && current.mode === "ids" ? current.ids : []);
        for (const item of range) ids.add(item.id);
        return { mode: "ids", ids };
      });
      if (!bulkSelectionAnchorId) setBulkSelectionAnchorId(selectedMessage?.id ?? message.id);
      return;
    }

    if (toggle) {
      toggleBulkSelection(message.id, !modifierSelectionStarted.current ? selectedMessage?.id ?? null : null);
      return;
    }

    modifierSelectionStarted.current = false;
    setBulkSelection({ mode: "ids", ids: new Set() });
    openInboxMessage(message, event.currentTarget as HTMLElement);
  }

  function optimisticallyApplyBulkReadState(
    action: "mark_read" | "mark_unread",
  ) {
    const snapshot = optimisticRemovalSnapshot();
    const context = {
      selection: bulkSelection,
      markUnread: action === "mark_unread",
      viewStatuses: effectiveMailStatuses,
      allStatuses: inboxWorkflowViews.map((view) => view.id),
    };
    const openedAt = context.markUnread ? undefined : new Date().toISOString();
    const navigationDelta = emptyInboxCounts();
    inboxPageStore.applyPageTransform((page, exact = { active: false, queryKey: "" }) =>
      applyBulkReadToPage(page, exact.active, context, navigationDelta, openedAt));
    if (snapshot.navigationUnreadCounts) {
      publishNavigationCounts(navigationCountsAfterBulkRead(snapshot.navigationUnreadCounts, navigationDelta, snapshot.page, context));
    }
    return snapshot;
  }

  function optimisticallyApplyBulkMarkerState(
    action: Extract<
      BulkEmailMessageAction,
      "flag" | "unflag" | "pin" | "unpin"
    >,
    messageIds: string[],
  ) {
    const snapshot = optimisticRemovalSnapshot();
    cancelPagination();
    inboxPageStore.applyBulkMarkerState(action, messageIds);
    return snapshot;
  }

  // Stateless over `readState`, so it is rebuilt each render around the current closures.
  const bulkActions = createInboxBulkActions<ReturnType<typeof optimisticRemovalSnapshot>>({
    readState,
    selection: bulkSelection,
    selectedCount: selectedBulkCount,
    busy: Boolean(bulkActionBusy),
    visibleMessages,
    loadedMessages: () => inboxPageRef.current.messages,
    querySelection: () => ({
      ...inboxAccountScope(mailAccountFilter),
      workflows: activeInboxQuery.workflows,
      conversations: activeInboxQuery.conversations,
      includeOutgoing: activeInboxQuery.includeOutgoing,
      category: activeInboxQuery.category,
      priority: activeInboxQuery.priority,
      flag: activeInboxQuery.flag,
      flagged: activeInboxQuery.flagged,
      unread: activeInboxQuery.unread,
      q: activeInboxQuery.q,
    }),
    confirmDestructive: count => window.confirm(`Apply this action to ${count} selected email${count === 1 ? "" : "s"}?`),
    statusLeavesView: mailStatusChangeLeavesActiveScope,
    snoozeLeavesView: action => action === "snooze" ? !snoozedView : snoozedView,
    unmuteLeavesView: () => mutedView,
    applyReadState: optimisticallyApplyBulkReadState,
    applyMarkerState: optimisticallyApplyBulkMarkerState,
    removeMessages: optimisticallyRemoveMessages,
    restore: restoreOptimisticRemoval,
    fenceCaches: fenceReadCaches,
    reconcilePages: reconcileReadStateInPages,
    save: mailMessages.runBulkMessageAction,
    setBusy: setBulkActionBusy,
    clearSelection: () => setBulkSelection({ mode: "ids", ids: new Set() }),
    notify: message => toast(message),
    refreshExactCounts: refreshExactInboxCountsWithoutCollapsingPages,
    clearCache: clearInboxCache,
    reload: () => { void loadInbox(); },
    reloadInBackground: () => { void loadInboxRef.current({ background: true }); },
    refreshCategoryCounts,
  });
  const runBulkAction = bulkActions.run;

  function handleInboxScroll(event: React.UIEvent<HTMLDivElement>) {
    if (!active || document.hidden || inboxLoadMoreError) return;
    const { clientHeight, scrollHeight, scrollTop } = event.currentTarget;
    if (clientHeight > 0 && scrollTop > 0 && scrollHeight - scrollTop - clientHeight <= 120) {
      void loadMoreInbox();
    }
  }

  function updateDraftInInboxPages(
    draftId: string,
    updater: (draft: PendingEmailDraft) => PendingEmailDraft,
  ) {
    inboxPageStore.updateDraft(
      draftId,
      updater,
      manager.workspace.emailDrafts.find((draft) => draft.id === draftId) ??
        (deepLinkedInboxMessage ? inboxMessageDrafts(deepLinkedInboxMessage).find(draft => draft.id === draftId) : undefined),
    );
    updateSelectedMessageDrafts(message => ({
      ...message,
      drafts: inboxMessageDrafts(message).map(draft => draft.id === draftId ? updater(draft) : draft),
      draft: undefined,
    }));
  }

  function removeDraftFromInboxPages(
    draftId: string,
    options: { collapse: boolean },
  ) {
    inboxPageStore.removeDraft(draftId, options);
    updateSelectedMessageDrafts(message => ({ ...message, ...withoutInboxMessageDraft(message, draftId) }));
  }

  // Stateless over the workspace, so it is rebuilt each render around the current closures.
  const draftActions = createInboxDraftActions({
    updatePendingText: manager.updatePendingEmailDraft,
    updatePendingReplyMode: manager.updatePendingEmailDraftReplyMode,
    savePending: manager.savePendingEmailDraft,
    rejectPending: manager.rejectPendingEmailDraft,
    sendPending: manager.sendPendingEmailDraft,
    updateShownDraft: updateDraftInInboxPages,
    removeShownDraft: removeDraftFromInboxPages,
    candidateSources: () => [deepLinkedInboxMessage, mailboxSourceRef.current, ...inboxPageRef.current.messages, ...manager.workspace.emailMessages],
    mergeSavedDraft: mergeSavedEmailDraft,
    closeCompose,
    notifyDraftSaved: () => toast({
      tone: "success",
      body: "Draft saved.",
      durationMs: 4000,
      actions: [{ label: "View drafts", onClick: () => void changeMailbox("drafts") }],
    }),
    clearCache: clearInboxCache,
    reload: () => { void loadInbox(); },
  });
  const handlePendingEmailDraftChange = draftActions.changeText;
  const handlePendingEmailDraftReplyModeChange = draftActions.changeReplyMode;
  const handleSavePendingEmailDraft = draftActions.save;
  const handleRejectPendingEmailDraft = draftActions.reject;
  const handleSendPendingEmailDraft = draftActions.send;
  const draftSaved = draftActions.composeSaved;

  const gmailLastSuccessfulSyncLabel =
    gmailSyncHealth?.lastSuccessfulSyncAt &&
    Number.isFinite(Date.parse(gmailSyncHealth.lastSuccessfulSyncAt))
      ? new Date(gmailSyncHealth.lastSuccessfulSyncAt).toLocaleString()
      : "before Albarque could confirm a successful sync";

  let emptyTitle = tInbox("noForwarding.title");
  let emptyDescription = tInbox("noForwarding.description");
  let emptyActionLabel: string | null = tInbox("noForwarding.action");

  if (mailSetupReady) {
    emptyTitle = tInbox("forwardingVerified.title");
    emptyDescription = tInbox("forwardingVerified.description");
    emptyActionLabel = null;
  } else if (emailConnected && confirmationReceived) {
    emptyTitle = tInbox("confirmForwarding.title");
    emptyDescription = tInbox("confirmForwarding.description");
    emptyActionLabel = tInbox("confirmForwarding.action");
  } else if (emailConnected) {
    emptyTitle = tInbox("finishSetup.title");
    emptyDescription = tInbox("finishSetup.description");
    emptyActionLabel = tInbox("finishSetup.action");
  }

  function clearMailboxFilters() {
    setMailboxAccount("");
    setMailboxRange({ days: "", since: 0 });
  }

  async function changeMailbox(view: InboxMailbox) {
    if (view === mailboxView && requestedMailbox !== "compose") return;
    if (outboundLeaveRef.current && !await outboundLeaveRef.current()) return;
    navigateMailbox(view);
  }

  function navigateMailbox(view: InboxMailbox) {
    if (deepLinkedInboxMessage) mailboxSourceRef.current = deepLinkedInboxMessage;
    setMailboxChanged(true);
    setSelectedInboxMessageId(null);
    setBulkSelection({ mode: "ids", ids: new Set() });
    setBulkSelectionAnchorId(null);
    modifierSelectionStarted.current = false;
    clearMailboxFilters();
    setParams({
      mailbox: view === "inbox" ? null : view,
      ...(legacyMailbox ? { workflow: statusSelection.filter(value => !value.startsWith("!") && value !== "spam" && value !== "trash") } : {}),
      message: null,
      refine: null,
    });
  }

  function closeCompose() {
    setComposeOpen(false);
    if (requestedMailbox === "compose") setParams({ mailbox: null, to: null, name: null });
  }

  const mailboxPicker = <InboxMailboxPicker
    view={mailboxView}
    disabled={!emailConnected && !outboundView}
    onChange={view => void changeMailbox(view)}
    onEmptyTrash={mailboxView === "trash" && trashCount > 0 ? () => setEmptyingTrash(true) : undefined}
  />;
  const mailboxFilterAccounts = mailAccounts.accounts.filter(account =>
    !mailAccountFilter.length || mailAccountFilter.includes(account.id));
  const mailboxFilters = outboundView ? (
    <div className="om-inbox-filter-controls om-outbound-filter-controls">
      <label>
        <span>Account</span>
        <select value={mailboxAccount} onChange={event => setMailboxAccount(event.target.value)}>
          <option value="">All selected accounts</option>
          {mailboxFilterAccounts.map(account => <option key={account.id} value={account.id}>{account.email}</option>)}
        </select>
      </label>
      <label>
        <span>{outboundView === "drafts" ? "Last edited" : "Sent date"}</span>
        <select value={mailboxRange.days} onChange={event => {
          const days = event.target.value;
          setMailboxRange({ days, since: days ? Date.now() - Number(days) * 86400000 : 0 });
        }}>
          <option value="">Any time</option>
          <option value="7">Past 7 days</option>
          <option value="30">Past 30 days</option>
        </select>
      </label>
      <button type="button" className="om-button om-button-quiet" onClick={clearMailboxFilters}>Clear filters</button>
    </div>
  ) : undefined;

  const legacySyncStatus = !mailAccounts.enabled && gmailSyncHealth &&
    ["delayed", "retrying", "reauth_required"].includes(gmailSyncHealth.status) ? (
    <GmailSyncStatus
      key={manager.userId}
      status={gmailSyncHealth.status}
      lastSuccessfulSyncLabel={gmailLastSuccessfulSyncLabel}
      busy={gmailSyncBusy}
      connected={emailConnected}
      onSync={() => void triggerGmailSyncNow()}
      onRecovered={() => {
        clearInboxCache();
        void loadInboxRef.current();
      }}
    />
  ) : null;

  // Whole-mailbox search matches use the regular row, so they get the same actions as other mail.
  const reportInboxError = (error: unknown) => toast({ tone: "error", body: error instanceof Error ? error.message : String(error), durationMs: 6000 });
  const wholeMailboxSearchSection = mailboxSearchTargets.length ? (
    <MailboxSearchSection
      accounts={mailboxSearchTargets}
      state={wholeMailboxSearch}
      shownIds={new Set(visibleMessages.map((message) => message.id))}
      renderRow={(message) => (
        <InboxMessageListRow
          processingLabel={tInboxConversationStatus(message)}
                            needsAction={Boolean(needsActionReason(message))}
          key={"mailbox-search:" + message.id}
          message={message}
          checked={isBulkMessageSelected(message.id)}
                            onDragStart={event => startMessageDrag(message, event)}
          selected={selectedBulkCount === 0 && selectedMessage?.id === message.id}
          pinBusy={pendingPinMessageIds.has(message.id)}
          showReceivingAccount={showReceivingAccount}
          onOpenDelivery={handleInboxDeliverySelection}
          snoozeChip={isSnoozed(message.snoozedUntil) && message.snoozedUntil
            ? tSnooze("chip", { time: snoozeReturnLabel(message.snoozedUntil, mailLocale) }) : undefined}
          unsnoozeLabel={tSnooze("unsnooze")}
          mutedChip={message.mutedAt ? tMute("chip") : undefined}
          onUnsnooze={() => void snoozeInboxMessage(message, null).catch(reportInboxError)}
          onMarkerCommand={(command) => void runOptimisticInboxCommand(inboxMarkerSource(message, command), command).catch(reportInboxError)}
          onLongPress={(longPressedMessage, sourceElement, position) =>
            handleInboxMessageLongPress(longPressedMessage, sourceElement, position)}
          onSelect={(event) => handleInboxMessageSelection(message, event)}
        />
      )}
    />
  ) : null;

  const inboxActions = (
    <>
      <MailAccountPicker
        accounts={mailAccounts.enabled ? mailAccounts.accounts : []}
        selectedIds={mailAccounts.enabled ? mailAccountFilter : []}
        primaryAccountId={mailAccounts.enabled ? mailAccounts.primaryAccountId : null}
        emptyState={!mailAccounts.loaded ? (
          <p role="status">{localizedCopy(mailLocale, "Loading email accounts…", "正在加载邮箱…", "メールアカウントを読み込み中…")}</p>
        ) : mailAccounts.error ? (
          <p role="status">{localizedCopy(mailLocale, "Could not load email accounts.", "无法加载邮箱。", "メールアカウントを読み込めませんでした。")}</p>
        ) : emailConnected && !mailAccounts.enabled ? (
          <p>{localizedCopy(mailLocale, "Showing mail from your connected inbox.", "正在显示已连接邮箱的邮件。", "接続済みの受信トレイを表示しています。")}</p>
        ) : undefined}
        legacySyncStatus={legacySyncStatus}
        onRefresh={mailAccounts.enabled ? mailAccounts.refresh : undefined}
        onSync={mailAccounts.enabled ? async () => {
          const shown = mailAccountFilter.length
            ? mailAccounts.accounts.filter(a => mailAccountFilter.includes(a.id))
            : mailAccounts.accounts;
          const active = shown.filter(a => a.enabled !== false && a.status === "connected");
          for (const account of active) {
            try {
              await mailApi.sync(account.id);
            } catch {}
          }
          await mailAccounts.refresh();
          clearInboxCache();
          void loadInboxRef.current();
          announceChange("emailConversation");
        } : undefined}
        onApply={async (ids, primaryAccountId) => {
          const revision = ++mailboxSwitchRevision.current;
          if (primaryAccountId && primaryAccountId !== mailAccounts.primaryAccountId) await mailAccounts.savePrimaryAccount(primaryAccountId);
          if (revision !== mailboxSwitchRevision.current) return;
          setBulkSelection({ mode: "ids", ids: new Set() });
          setBulkSelectionAnchorId(null);
          const accountKey = [...ids].sort().join(",");
          if (accountKey !== mailAccountFilterKey) {
            setMailboxAccount("");
            const saved = readChipSelections(accountKey);
            const statuses = saved?.statuses ?? [];
            const categories = saved?.categories ?? [];
            const labels = saved?.categoryDefaultsMigrated ? null : await loadInboxCategorySettings(transport, manager.userId).catch(() => null);
            if (revision !== mailboxSwitchRevision.current) return;
            if (labels) updateChipSelections(statuses, importLegacyInboxExclusions(categories, labels), accountKey);
            else {
              setStatusSelection(visibleInboxSelection(statuses));
              setCategoryFilter(categories);
            }
          }
          setParams({ accountId: ids });
        }}
      />
      <Link className="om-button om-button-secondary om-inbox-mailing-lists" href={{pathname:"/inbox/mailing-lists",query:mailingListNavigation(searchParams,mailAccountFilter)}} onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigateClient("/inbox/mailing-lists?" + new URLSearchParams(mailingListNavigation(searchParams, mailAccountFilter)));
      }}>{mailingListLabel}</Link>
      {shortcutsEnabled ? <InboxShortcutsButton onClick={() => setShortcutHelpOpen(true)} /> : null}
      <button
        type="button"
        className="om-button om-button-primary om-inbox-quick-action"
        disabled={!emailConnected}
        onClick={() => setComposeOpen(true)}
      >
        <Plus size={14} />
        Compose
      </button>
    </>
  );

  function renderSelectedMessage(selectedMessage: InboxMessageListItem) {
    return (
      <EmailMessageCard
        key={selectedMessage.id}
        userId={manager.userId}
        message={selectedMessage}
        availableLabels={availableLabels}
        forwardSignature={signatureForAccount(selectedMessage.accountId)}
        draftingPreferences={preferencesForAccount(selectedMessage.accountId)}
        replyExcludedEmails={replyExcludedEmails}
        onSaveForwardSignature={(signature, language) => saveDefaultSignature(selectedMessage.accountId, signature, language)}
        layout="pane"
        managerName={manager.assistantName}
        toolbarTarget={messageToolbar}
        compactInboxLayout={!outboundView}
        hideToolbarActions={selectedBulkCount > 0}
        compactActionCommand={pendingCompactInboxAction?.command}
        showReceivingAccount={showReceivingAccount}
        compactAction={
          pendingCompactInboxAction?.messageId ===
          selectedMessage.id
            ? pendingCompactInboxAction.action
            : undefined
        }
        onCompactActionHandled={() =>
          setPendingCompactInboxAction(null)
        }
        pinBusy={pendingPinMessageIds.has(
          selectedMessage.id,
        )}
        onReadStateChange={isUnread => changeMessageReadState(selectedMessage, isUnread)}
        onSnooze={until => snoozeInboxMessage(selectedMessage, until)}
        onMute={muted => muteInboxMessage(selectedMessage, muted ? "mute" : "unmute")}
        onCommand={async (command, statusSource, waitForSave) => {
          return await runOptimisticInboxCommand(
            selectedMessage,
            command,
            statusSource,
            waitForSave,
          );
        }}
        onDraft={async (instructions, signal) => {
          const result =
            await manager.generateDraftForEmailMessage(
              selectedMessage.id,
              instructions,
              signal,
            );
          if (signal?.aborted) return result;
          clearInboxCache();
          await loadInbox();
          return result;
        }}
        onReviseDraft={async (currentDraft, feedback, expectedUpdatedAt) => {
          const result =
            await manager.generateDraftForEmailMessage(
              selectedMessage.id,
              "",
              undefined,
              { currentDraft, feedback, expectedUpdatedAt },
            );
          if (result.ok) {
            clearInboxCache();
            await loadInbox();
          }
          return result;
        }}
        onDraftChange={handlePendingEmailDraftChange}
        onDraftReplyModeChange={
          handlePendingEmailDraftReplyModeChange
        }
        onRejectDraft={handleRejectPendingEmailDraft}
        onSaveDraft={handleSavePendingEmailDraft}
        onSendDraft={handleSendPendingEmailDraft}
        onManualDraftSaved={(draft) => {
          clearInboxCache();
          mergeSavedEmailDraft(selectedMessage.id, draft);
        }}
        onSaveFollowUp={async (deadlineDate) => {
          if (deadlineDate === null) {
            const { taskId } = await emailTools.clearFollowUp(selectedMessage.id, manager.userId);
            manager.updateWorkspaceState(workspace => ({ ...workspace, tasks: workspace.tasks.filter(item => item.id !== taskId) }));
            return;
          }
          const task = await saveEmailFollowUp({ emailTools, message: selectedMessage, deadlineDate, locale: mailLocale, ownerId: manager.userId });
          manager.updateWorkspaceState(workspace => ({
            ...workspace, tasks: [task, ...workspace.tasks.filter(item => item.id !== task.id)],
          }));
        }}
        onTriageChange={(update) => saveMessageTriage(selectedMessage, update)}
      />
    );
  }

  return (
    <>
      <div
        className="om-main-scroll om-inbox-main-scroll"
        onScroll={handleInboxScroll}
      >
        <ApprovalInbox destination="inbox" reviewOnly />
        {gmailSyncHealth?.status === "reauth_required" ? (
          <div className="om-inbox-recovery" role="status">
            Gmail stopped receiving new mail after its Google permission
            expired. Last successful sync: {gmailLastSuccessfulSyncLabel}.{" "}
            <button
              type="button"
              className="om-button om-button-secondary"
              onClick={() =>
                window.location.assign(
                  "/api/email/connectors/gmail/oauth/authorize",
                )
              }
            >
              Reconnect Gmail
            </button>
          </div>
        ) : null}
        {hasForwardedMailBeforeVerification ? (
          <div className="om-inbox-recovery" role="status">{tInbox("forwardingEnabled")}</div>
        ) : null}

        <SnoozeDialog open={snoozeTarget !== null} busy={snoozeBusy}
          onSnooze={until => submitSnoozeTarget(until)} onClose={() => { if (!snoozeBusy) setSnoozeTarget(null); }} />
        <InboxShortcutHelp open={shortcutHelpOpen} rows={availableInboxShortcuts(shortcutHandlers)} onClose={() => setShortcutHelpOpen(false)} />
        <V2InboxFilters
              mailboxControl={mailboxPicker}
              mailboxFilters={mailboxFilters}
              mailboxFilterCount={Number(Boolean(mailboxAccount)) + Number(Boolean(mailboxRange.since))}
              phoneFilterCount={statusSelection.length + categoryFilter.length + Number(flaggedOnly) + Number(unreadOnly) + Number(sortOrder !== "newest") + Number(mailAccountFilter.length > 0)}
              mailboxLabel={snoozedView ? tSnooze("view") : mutedView ? tMute("view") : inboxMailboxLabels[mailboxView]}
              advancedSearchRef={!outboundView ? setAdvancedSearchTarget : undefined}
              // Every mailbox uses the same toolbar, so switching mailboxes never moves a control.
              directAdvancedSearch
              searchControls={outboundView ? <MailboxSearch value={mailboxSearch} onChange={setMailboxSearch} /> : <EmailSearchTools userId={manager.userId} query={activeInboxQuery} accounts={mailAccounts.accounts} accountsLoaded={mailAccounts.loaded && !mailAccounts.error}
                directAdvancedSearch
                advancedTarget={advancedSearchTarget}
                statusSelection={mailboxView === "inbox" ? statusSelection : undefined}
                onApply={(next, source) => {
                const accountIds = inboxAccountIds(next);
                const categories = next.category.filter(value => value !== "!");
                if (next.statusSelection !== undefined) {
                  updateChipSelections(next.statusSelection, categories, accountIds.join(","));
                } else {
                  if (next.workflows.join(",") !== activeInboxQuery.workflows.join(",")) setStatusSelection(visibleInboxSelection(next.workflows));
                  setCategoryFilter(categories);
                }
                setPriorityFilter(next.priority);
                setFlagFilter(next.flag);
                setFlaggedOnly(next.flagged);
                setUnreadOnly(next.unread);
                setSortOrder(next.sort);
                setSearchInput(next.q);
                setSearchQuery(next.q);
                const closeFilters = source === "advanced";
                setParams(
                  { accountId: accountIds, ...(closeFilters ? { refine: null } : {}) },
                  closeFilters ? { replace: true, state: null } : undefined,
                );
              }} />}
              heading={
                <>
                  <h1 className="om-main-header-eyebrow om-main-header-single-title">
                    {t("inbox.eyebrow")}
                  </h1>
                </>
              }
              actions={inboxActions}
              messageActions={
                <div ref={setMessageToolbar} className="om-inbox-message-toolbar" role="group" aria-label="Message actions">
                  {(outboundView || !showInboxShell || !selectedMessage) && selectedBulkCount === 0 ? (
                    <div className="om-email-reader-actions om-inbox-placeholder-actions">
                      <button type="button" className="om-button om-button-secondary om-email-card-action" disabled>Mark</button>
                      <div className="om-card-more-menu">
                        <button type="button" className="om-button om-button-secondary om-email-card-action" aria-label="More" title="More" disabled>
                          <MoreHorizontal size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              }
              flagFilter={flagFilter}
              flaggedOnly={flaggedOnly}
              unreadOnly={unreadOnly}
              liveUpdateNotice={inboxLiveUpdateNotice}
              hasSearchFilter={Boolean(searchQuery)}
              priorityFilter={priorityFilter}
              searchInput={searchInput}
              searchQuery={searchQuery}
              sortOrder={sortOrder}
              refineOpen={refineOpen}
              onRefineOpen={openInboxRefine}
              onRefineClose={closeInboxRefine}
              onClear={() => {
                setPriorityFilter("all");
                setFlagFilter("all");
                setFlaggedOnly(false);
                setUnreadOnly(false);
                setSearchInput("");
                setSearchQuery("");
              }}
              onFlag={setFlagFilter}
              onFlagged={setFlaggedOnly}
              onUnread={setUnreadOnly}
              onPriority={setPriorityFilter}
              onSearchInput={setSearchInput}
              onSearchClear={() => {
                setSearchInput("");
                setSearchQuery("");
              }}
              onSort={setSortOrder}
              selectionControls={mailboxView === "inbox" && !sidebarFolders ? <div className="om-inbox-selection-slot"><InboxSelectionChips
                statuses={statusSelection}
                categories={categoryFilter}
                labels={categoryLabels}
                counts={displayedInboxUnreadCounts}
                openCounts={displayedInboxCounts}
                onStatus={status => updateChipSelections(cycleInboxChip(statusSelection.filter(value => value !== "spam" && value !== "trash"), status), categoryFilter)}
                onCategory={category => updateChipSelections(statusSelection, cycleInboxChip(categoryFilter, category))}
                onClearStatus={() => updateChipSelections([], categoryFilter)}
                onClearCategories={() => updateChipSelections(statusSelection, [])}
                onIntent={prefetchChipSelection}
                pendingPinIds={pendingCategoryPinIds}
                onPin={label => void toggleCategoryPin(label)}
                onManage={openCategoryManager}
              /></div> : null}
            />
        {sidebarFolders ? createPortal(<InboxFolderNav
          statuses={statusSelection}
          categories={categoryFilter}
          labels={categoryLabels}
          counts={displayedInboxUnreadCounts}
          openCounts={displayedInboxCounts}
          onStatuses={next => updateChipSelections(next.filter(value => value !== "spam" && value !== "trash"), categoryFilter)}
          onCategories={next => updateChipSelections(statusSelection, next)}
          onIntent={prefetchChipSelection}
          onManage={button => openCategoryManager(button)}
          onCreate={button => openCategoryManager(button, "new")}
          pendingPinIds={pendingCategoryPinIds}
          onPin={label => void toggleCategoryPin(label)}
          onDropMessages={(label, ids) => void addDroppedMessagesToCategory(label, ids)}
        />, sidebarFolders) : null}
        {!showInboxShell && !outboundView && setupVisibleMessages.length === 0 ? (
          <EmptyState
            icon={<Mail size={22} />}
            title={emptyTitle}
            description={emptyDescription}
            actions={
              emptyActionLabel ? (
                <button
                  type="button"
                  className="om-button om-button-secondary"
                  onClick={() => manager.openEmailWizard()}
                >
                  {emptyActionLabel}
                </button>
              ) : null
            }
          />
        ) : null}

        {showInboxShell || outboundView ? (
          <>
            {inboxCountError ? <p className="quiet" role="status">Could not update counts. <button type="button" onClick={() => loadInboxRef.current({ background: true })}>Retry counts</button></p> : null}
            <div className="om-inbox-content">
            {outboundView ? (
              <StandaloneMailboxPanel
                key={outboundView}
                initialMode={outboundView}
                selectedAccountIds={mailAccountFilter}
                primaryAccountId={mailAccounts.primaryAccountId}
                inline={{
                  view: outboundView,
                  query: mailboxSearch.trim(),
                  accountId: mailboxAccount,
                  since: mailboxRange.since,
                  leaveRef: outboundLeaveRef,
                  onSent: () => navigateMailbox("sent"),
                }}
                onClose={closeCompose}
                onDraftSaved={draftSaved}
              />
            ) : <>
            {(!inboxQueryReady || (inboxAwaitingFirstLoad && visibleMessages.length === 0)) && !explicitlySelectedMessage ? (
              <div className="om-inbox-split-layout">
                <div className="om-inbox-message-list">
                  <div className="om-page-loading om-inbox-loading quiet" role="status" aria-busy="true" aria-label={inboxAwaitingFirstLoad ? loadingInboxLabel : undefined}>
                    {inboxAwaitingFirstLoad ? loadingInboxText : snoozedView ? tSnooze("loading") : mutedView ? tMute("loading") : flaggedOnly
                      ? localizedCopy(mailLocale, "Loading flagged messages…", "正在加载加旗标的邮件…", "フラグ付きメールを読み込み中…")
                      : localizedCopy(mailLocale, "Updating Inbox...", "正在更新收件箱…", "受信トレイを更新中…")}
                  </div>
                </div>
                <div className="om-inbox-reading-pane" aria-hidden="true" />
              </div>
            ) : (
              <>
                <div className="om-inbox-split-layout">
                  {visibleMessages.length === 0 && !inboxPage.nextCursor &&
                  !explicitlySelectedMessage ? (
                    <>
                    <div className="om-inbox-message-list"><EmptyState
                      icon={
                        snoozedView ? <AlarmClock size={22} /> : mutedView ? <BellOff size={22} /> : flaggedOnly ? <Flag size={22} /> : <Mail size={22} />
                      }
                      title={
                        inboxError ? "Could not load messages" : snoozedView ? tSnooze("emptyTitle") : mutedView ? tMute("emptyTitle") : mailStatusFilter.length > 0 && totalInboxCount > 0 ? tQueues("emptyTitle") : flaggedOnly && unreadOnly
                          ? "No flagged unread messages"
                          : flaggedOnly
                            ? "No flagged messages"
                            : unreadOnly
                              ? "No unread messages"
                              : hasInboxCount
                                ? "No messages match"
                                : emptyTitle
                      }
                      actions={inboxError ? <button type="button" className="om-button om-button-secondary" disabled={inboxLoading} onClick={retryInbox}>Retry</button> : undefined}
                      description={
                        inboxError ? inboxError : snoozedView ? tSnooze("emptyDescription") : mutedView ? tMute("emptyDescription") : mailStatusFilter.length > 0 && totalInboxCount > 0 ? tQueues("emptyDescription") : flaggedOnly
                          ? "Flag a message to keep it easy to find here."
                          : unreadOnly
                            ? "Read messages stay out of this view."
                            : hasInboxCount
                              ? "Adjust your search or filters, or choose another view."
                              : emptyDescription
                      }
                    />{inboxError ? null : wholeMailboxSearchSection}</div>
                    <div className="om-inbox-reading-pane"><div className="om-inbox-mailbox-placeholder quiet">Select a message</div></div>
                    </>
                  ) : (
                    <>
                      <div
                        className="om-inbox-message-list"
                        role="listbox"
                        aria-label="Inbox messages"
                        aria-multiselectable="true"
                        aria-activedescendant={shortcutActiveRowId ? inboxRowDomId(shortcutActiveRowId) : undefined}
                        aria-busy={
                          inboxLoading || pendingPinMessageIds.size > 0
                        }
                        ref={inboxMessageListRef}
                        onScroll={handleInboxScroll}
                      >
                        {inboxAwaitingFirstLoad ? <div className="om-page-loading om-inbox-loading quiet" role="status" aria-busy="true" aria-label={loadingInboxLabel}>{loadingInboxText}</div> : null}
                        <InboxBulkActionBar
                          mailStatusFilter={mailStatusFilter}
                          selectedCount={selectedBulkCount}
                          matchingCount={displayedInboxPage?.countsExact ? matchingMessageCount : null}
                          selectionMode={bulkSelection.mode}
                          allMatchingSelected={
                            bulkSelection.mode === "query" &&
                            bulkSelection.excludedIds.size === 0
                          }
                          busyAction={bulkActionBusy}
                          snoozeAction={snoozedView ? "unsnooze" : "snooze"}
                          onSnooze={() => setSnoozeTarget("bulk")}
                          muteAction={bulkMuteAction}
                          categories={bulkCategoryOptions}
                          onCategoryAction={(action, labelId) => {
                            if (contextPosition) closeLongPressActionSheet();
                            void runBulkAction(action, { labelId }).catch((error) => {
                              toast({ tone: "error", body: error instanceof Error ? error.message : String(error), durationMs: 6000 });
                            });
                          }}
                          actionsTarget={messageToolbar}
                          contextActionsTarget={contextPosition && longPressMessage && isBulkMessageSelected(longPressMessage.id) && selectedBulkCount > 1
                            ? contextBulkToolbar : null}
                          onSelectAllMatching={toggleAllMatchingMessages}
                          onClear={() => {
                            modifierSelectionStarted.current = false;
                            if (contextPosition) closeLongPressActionSheet();
                            setBulkSelection({ mode: "ids", ids: new Set() });
                          }}
                          onAction={(action) => {
                            if (contextPosition) closeLongPressActionSheet();
                            void runBulkAction(action).catch((error) => {
                              toast({
                                tone: "error",
                                body:
                                  error instanceof Error
                                    ? error.message
                                    : String(error),
                                durationMs: 6000,
                              });
                            });
                          }}
                        />
                        {displayedInboxPage?.hasPinned ? (
                          <div
                            className="om-inbox-group-header"
                            data-inbox-layout-key="inbox-group-pinned"
                            data-inbox-group-header="true"
                          >
                            <Pin size={14} />
                            Pinned
                          </div>
                        ) : null}
                        {pinnedMessages.map((message) => (
                          <InboxMessageListRow
                            processingLabel={tInboxConversationStatus(message)}
                            needsAction={Boolean(needsActionReason(message))}
                            key={message.id}
                            message={message}
                            checked={isBulkMessageSelected(message.id)}
                            onDragStart={event => startMessageDrag(message, event)}
                            selected={selectedBulkCount === 0 && (selectedMessage?.id === message.id || Boolean(message.deliveryCopies?.some(copy => copy.id === selectedMessage?.id)))}
                            pinBusy={pendingPinMessageIds.has(message.id)}
                            showReceivingAccount={showReceivingAccount}
                            onOpenDelivery={handleInboxDeliverySelection}
                            snoozeChip={isSnoozed(message.snoozedUntil) && message.snoozedUntil
                              ? tSnooze(snoozedView ? "returns" : "chip", { time: snoozeReturnLabel(message.snoozedUntil, mailLocale) }) : undefined}
                            unsnoozeLabel={tSnooze("unsnooze")}
                            mutedChip={message.mutedAt ? tMute("chip") : undefined}
                            onUnsnooze={() => void snoozeInboxMessage(message, null)
                              .then(() => toast({ tone: "success", body: tSnooze("unsnoozed"), durationMs: 4000 }))
                              .catch((error) => toast({ tone: "error", body: error instanceof Error ? error.message : String(error), durationMs: 6000 }))}
                            onMarkerCommand={(command) =>
                              void runOptimisticInboxCommand(
                                inboxMarkerSource(message, command),
                                command,
                              ).catch((error) => {
                                toast({
                                  tone: "error",
                                  body:
                                    error instanceof Error
                                      ? error.message
                                      : String(error),
                                  durationMs: 6000,
                                });
                              })
                            }
                            onLongPress={(longPressedMessage, sourceElement, position) =>
                              handleInboxMessageLongPress(
                                longPressedMessage,
                                sourceElement,
                                position,
                              )
                            }
                            onSelect={(event) =>
                              handleInboxMessageSelection(message, event)
                            }
                          />
                        ))}
                        {displayedInboxPage?.hasPinned &&
                        displayedInboxPage.hasUnpinned ? (
                          <div
                            className="om-inbox-group-header"
                            data-inbox-layout-key="inbox-group-other"
                            data-inbox-group-header="true"
                          >
                            Other messages
                          </div>
                        ) : null}
                        {unpinnedMessages.map((message) => (
                          <InboxMessageListRow
                            processingLabel={tInboxConversationStatus(message)}
                            needsAction={Boolean(needsActionReason(message))}
                            key={message.id}
                            message={message}
                            checked={isBulkMessageSelected(message.id)}
                            onDragStart={event => startMessageDrag(message, event)}
                            selected={selectedBulkCount === 0 && (selectedMessage?.id === message.id || Boolean(message.deliveryCopies?.some(copy => copy.id === selectedMessage?.id)))}
                            pinBusy={pendingPinMessageIds.has(message.id)}
                            showReceivingAccount={showReceivingAccount}
                            onOpenDelivery={handleInboxDeliverySelection}
                            snoozeChip={isSnoozed(message.snoozedUntil) && message.snoozedUntil
                              ? tSnooze(snoozedView ? "returns" : "chip", { time: snoozeReturnLabel(message.snoozedUntil, mailLocale) }) : undefined}
                            unsnoozeLabel={tSnooze("unsnooze")}
                            mutedChip={message.mutedAt ? tMute("chip") : undefined}
                            onUnsnooze={() => void snoozeInboxMessage(message, null)
                              .then(() => toast({ tone: "success", body: tSnooze("unsnoozed"), durationMs: 4000 }))
                              .catch((error) => toast({ tone: "error", body: error instanceof Error ? error.message : String(error), durationMs: 6000 }))}
                            onMarkerCommand={(command) =>
                              void runOptimisticInboxCommand(
                                inboxMarkerSource(message, command),
                                command,
                              ).catch((error) => {
                                toast({
                                  tone: "error",
                                  body:
                                    error instanceof Error
                                      ? error.message
                                      : String(error),
                                  durationMs: 6000,
                                });
                              })
                            }
                            onLongPress={(longPressedMessage, sourceElement, position) =>
                              handleInboxMessageLongPress(
                                longPressedMessage,
                                sourceElement,
                                position,
                              )
                            }
                            onSelect={(event) =>
                              handleInboxMessageSelection(message, event)
                            }
                          />
                        ))}
                        <div
                          className="om-inbox-load-more-status"
                          role="status"
                        >
                          {inboxLoadingMore ? "Loading more messages..." : null}
                          {inboxPage.nextCursor && !inboxLoadingMore ? (
                            <button
                              type="button"
                              className="om-button om-button-secondary"
                              onClick={() => void loadMoreInbox()}
                            >
                              {inboxLoadMoreError
                                ? localizedCopy(mailLocale, "Could not load more. Retry", "无法加载更多邮件。重试", "メールをさらに読み込めませんでした。再試行")
                                : localizedCopy(mailLocale, "Load more messages", "加载更多邮件", "さらにメールを読み込む")}
                            </button>
                          ) : null}
                          {!inboxPage.nextCursor &&
                          !inboxLoadingMore &&
                          !inboxLoadMoreError
                            ? `All ${visibleMessages.length} messages loaded.`
                            : null}
                        </div>
                        {!inboxPage.nextCursor && !inboxLoadingMore ? wholeMailboxSearchSection : null}
                      </div>
                      {longPressMessage &&
                      longPressActionModel &&
                      typeof document !== "undefined"
                        ? createPortal(
                            <div className={contextPosition ? "om-inbox-context-shell" : "om-mobile-email-action-sheet-shell"}>
                              <button
                                type="button"
                                className="om-mobile-email-action-sheet-overlay"
                                aria-label="Close email actions"
                                onClick={closeLongPressActionSheet}
                              />
                              <section
                                ref={longPressSheetRef}
                                className={contextPosition ? "om-inbox-context-menu" : "om-mobile-email-action-sheet"}
                                role="dialog"
                                aria-modal="true"
                                aria-label={`Email actions for ${longPressMessage.subject || "email"}`}
                              >
                                {!contextPosition ? <div className="om-mobile-email-action-sheet-header">
                                  <div>
                                    <strong>Email actions</strong>
                                    <span className="om-mobile-email-action-sheet-subject">
                                      {longPressMessage.fromEmail} ·{" "}
                                      {longPressMessage.subject ||
                                        "(no subject)"}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    className="om-button om-button-secondary"
                                    onClick={closeLongPressActionSheet}
                                  >
                                    Close
                                  </button>
                                </div> : null}
                                {contextPosition?.statusOnly ? (
                                  <div className="om-mobile-email-action-sheet-list" role="menu" aria-label={tQueues("move")}>
                                    {longPressActionModel.moveActions.map(({ command }) => {
                                      const status = command && mailStatusForEmailCommand(command);
                                      if (!command || !status) return null;
                                      return (
                                        <button
                                          key={command}
                                          type="button"
                                          className="om-button om-button-secondary om-email-card-action"
                                          role="menuitem"
                                          onClick={() => continueCompactInboxAction("move", command)}
                                        >
                                          {tWorkflow(status)}
                                        </button>
                                      );
                                    })}
                                  </div>
                                ) : contextPosition && isBulkMessageSelected(longPressMessage.id) && selectedBulkCount > 1 ? (
                                  <div ref={setContextBulkToolbar} className="om-inbox-context-actions" />
                                ) : (
                                <div
                                  className="om-mobile-email-action-sheet-list"
                                  role="menu"
                                >
                                  {longPressActionModel.workAction?.kind === "command" && longPressActionModel.workAction.command
                                    && ["restore", "not_spam"].includes(longPressActionModel.workAction.command) ? (
                                    // Archived, deleted and spam mail offer their way back in the right-click menu too.
                                    <button type="button" className="om-button om-button-primary om-email-card-action" role="menuitem"
                                      onClick={() => continueCompactInboxAction("work", longPressActionModel.workAction?.command)}>
                                      {longPressActionModel.workAction.command === "not_spam" ? <MailCheck size={16} /> : <InboxIcon size={16} />}
                                      {longPressActionModel.workAction.label}
                                    </button>
                                  ) : null}
                                  {longPressActionModel.replyActions.length >
                                  0 ? (
                                    <button
                                      type="button"
                                      className="om-button om-button-primary om-email-card-action"
                                      role="menuitem"
                                      onClick={() =>
                                        continueCompactInboxAction("reply")
                                      }
                                    >
                                      <Send size={16} />
                                      Reply
                                    </button>
                                  ) : null}
                                  {longPressReplyAllAvailable ? (
                                    <button
                                      type="button"
                                      className="om-button om-button-secondary om-email-card-action"
                                      role="menuitem"
                                      onClick={() =>
                                        continueCompactInboxAction("reply_all")
                                      }
                                    >
                                      <ReplyAll size={16} />
                                      Reply all
                                    </button>
                                  ) : null}
                                  {longPressForwardAction ? (
                                    <button
                                      type="button"
                                      className="om-button om-button-secondary om-email-card-action"
                                      role="menuitem"
                                      onClick={() =>
                                        continueCompactInboxAction("forward")
                                      }
                                    >
                                      <Forward size={16} />
                                      Forward
                                    </button>
                                  ) : null}
                                  {longPressActionModel.moveActions.length >
                                  0 ? (
                                    <button
                                      type="button"
                                      className="om-button om-button-secondary om-email-card-action"
                                      role="menuitem"
                                      onClick={(event) => {
                                        if (!contextPosition) {
                                          continueCompactInboxAction("move");
                                          return;
                                        }
                                        const { left, top } = event.currentTarget.getBoundingClientRect();
                                        setContextPosition({ x: left, y: top, statusOnly: true });
                                      }}
                                    >
                                      <ArrowDownUp size={16} />
                                      {contextPosition ? tQueues("move") : "Move"}
                                    </button>
                                  ) : null}
                                  {isSnoozed(longPressMessage.snoozedUntil) || (longPressMessage.triage?.disposition === "inbox" && !longPressMessage.mutedAt) ? (
                                    <button type="button" className="om-button om-button-secondary om-email-card-action" role="menuitem"
                                      disabled={!isSnoozed(longPressMessage.snoozedUntil) && longPressMessage.isPinned === true}
                                      onClick={() => {
                                        const target = longPressMessage;
                                        closeLongPressActionSheet();
                                        if (!isSnoozed(target.snoozedUntil)) { setSnoozeTarget(target); return; }
                                        void snoozeInboxMessage(target, null)
                                          .then(() => toast({ tone: "success", body: tSnooze("unsnoozed"), durationMs: 4000 }))
                                          .catch(error => toast({ tone: "error", body: error instanceof Error ? error.message : String(error) }));
                                      }}>
                                      {isSnoozed(longPressMessage.snoozedUntil) ? <AlarmClockOff size={16} /> : <AlarmClock size={16} />}
                                      {isSnoozed(longPressMessage.snoozedUntil) ? tSnooze("unsnooze")
                                        : longPressMessage.isPinned ? tSnooze("unpinFirst") : tSnooze("actionEllipsis")}
                                    </button>
                                  ) : null}
                                  {longPressMessage.mutedAt || longPressMessage.triage?.disposition === "inbox" ? (
                                    <button type="button" className="om-button om-button-secondary om-email-card-action" role="menuitem"
                                      onClick={() => {
                                        const target = longPressMessage;
                                        const command = inboxMuteCommandFor(target);
                                        closeLongPressActionSheet();
                                        const before = getMessageTriage(target);
                                        const archived = inboxMuteArchives(target, command);
                                        void muteInboxMessage(target, command)
                                          .then(() => toast({
                                            tone: "success", body: tMute(command === "mute" ? "muted" : "unmuted"), durationMs: 6000,
                                            ...(command === "mute" ? { actions: [{ label: tMute("undo"), onClick: async () => {
                                              try { await undoInboxMute({ before, archived, unmute: () => muteInboxMessage(target, "unmute"), restore: patch => saveMessageTriage(target, patch) }); }
                                              catch { toast({ tone: "info", body: tMute("changed"), durationMs: 6000 }); }
                                            } }] } : {}),
                                          }))
                                          .catch(error => toast({ tone: "error", body: error instanceof Error ? error.message : String(error) }));
                                      }}>
                                      {longPressMessage.mutedAt ? <Bell size={16} /> : <BellOff size={16} />}
                                      {longPressMessage.mutedAt ? tMute("unmute") : tMute("mute")}
                                    </button>
                                  ) : null}
                                  <button type="button" className="om-button om-button-secondary om-email-card-action" role="menuitem"
                                    onClick={() => {
                                      closeLongPressActionSheet();
                                      void changeMessageReadState(longPressMessage, !longPressMessage.isUnread).catch(error =>
                                        toast({ tone: "error", body: error instanceof Error ? error.message : String(error) }));
                                    }}>
                                    <Mail size={16} />
                                    {longPressMessage.isUnread ? "Mark as read" : "Mark as unread"}
                                  </button>
                                  {contextPosition ? ([
                                    longPressMessage.isFlagged ? "unflag" : "flag",
                                    ...(canPinInboxMessage(longPressMessage)
                                      ? [longPressMessage.isPinned ? "unpin" : "pin"] as const : []),
                                  ] as const).map(command => (
                                    <button key={command} type="button" className="om-button om-button-secondary om-email-card-action" role="menuitem"
                                      onClick={() => {
                                        closeLongPressActionSheet();
                                        void runOptimisticInboxCommand(longPressMessage, command).catch(error =>
                                          toast({ tone: "error", body: error instanceof Error ? error.message : String(error) }));
                                      }}>
                                      {command === "flag" ? <Flag size={16} /> : command === "unflag" ? <FlagOff size={16} /> : command === "pin" ? <Pin size={16} /> : <PinOff size={16} />}
                                      {command.charAt(0).toUpperCase() + command.slice(1)}
                                    </button>
                                  )) : null}
                                  {!contextPosition && longPressMoreAvailable ? (
                                    <button
                                      type="button"
                                      className="om-button om-button-secondary om-email-card-action"
                                      role="menuitem"
                                      onClick={() =>
                                        continueCompactInboxAction("more")
                                      }
                                    >
                                      <MoreHorizontal size={16} />
                                      More
                                    </button>
                                  ) : null}
                                  {contextPosition ? (
                                    <button
                                      type="button"
                                      className="om-button om-button-secondary om-email-card-action"
                                      role="menuitem"
                                      onClick={() => {
                                        closeLongPressActionSheet();
                                        navigateClient("/projects?email=" + encodeURIComponent(longPressMessage.id));
                                      }}
                                    >
                                      <FolderPlus size={16} />
                                      {tProject("startFromEmail")}
                                    </button>
                                  ) : null}
                                  {contextPosition && longPressActionModel.detailsAction ? (
                                    <button type="button" className="om-button om-button-secondary om-email-card-action" role="menuitem"
                                      onClick={() => continueCompactInboxAction("details")}>
                                      <FileText size={16} />
                                      {longPressActionModel.detailsAction.label}
                                    </button>
                                  ) : null}
                                  {longPressActionModel.dangerActions.map(action => (
                                    <button key={action.label} type="button" className="om-button om-button-danger om-email-card-action" role="menuitem"
                                      onClick={() => continueCompactInboxAction("danger", action.command)}>
                                      {contextPosition ? (action.command === "mark_spam" ? <OctagonAlert size={16} /> : <Trash2 size={16} />) : null}
                                      {action.label}
                                    </button>
                                  ))}
                                </div>
                                )}
                              </section>
                            </div>,
                            document.body,
                          )
                        : null}
                      <div
                        className="om-inbox-reading-pane"
                        tabIndex={0}
                        data-mobile-open={compactMessageOpen ? "true" : "false"}
                      >
                        {selectedMessage ? (
                          <>
                            {compactMessageOpen ? (
                              <div className="om-inbox-mobile-message-header">
                                <button
                                  type="button"
                                  className="om-inbox-mobile-back"
                                  aria-label={localizedCopy(mailLocale, "Back to Inbox", "返回收件箱", "受信トレイに戻る")}
                                  onClick={closeCompactMessage}
                                >
                                  <ArrowLeft size={20} aria-hidden />
                                </button>
                                <div>
                                  <strong>
                                    {selectedMessage.subject || localizedCopy(mailLocale, "(no subject)", "（无主题）", "（件名なし）")}
                                  </strong>
                                </div>
                              </div>
                            ) : null}
                            {renderSelectedMessage(selectedMessage)}
                          </>
                        ) : (
                          <EmptyState
                            icon={<Mail size={22} />}
                            title="Select a message"
                            description="Choose a message from the list to read it here."
                          />
                        )}
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
            </>}
            </div>
          </>
        ) : null}

        {!showInboxShell && !outboundView && setupVisibleMessages.length > 0 ? (
          <div className="om-object-list">
            {setupVisibleMessages.map((message) => (
              <EmailMessageCard
                key={message.id}
                userId={manager.userId}
                managerName={manager.assistantName}
                message={message as InboxMessageListItem}
                availableLabels={availableLabels}
                forwardSignature={signatureForAccount((message as InboxMessageListItem).accountId)}
                draftingPreferences={preferencesForAccount((message as InboxMessageListItem).accountId)}
                replyExcludedEmails={replyExcludedEmails}
                onSaveForwardSignature={(signature, language) => saveDefaultSignature((message as InboxMessageListItem).accountId, signature, language)}
                pinBusy={pendingPinMessageIds.has(message.id)}
                onReadStateChange={isUnread => changeMessageReadState(message as InboxMessageListItem, isUnread)}
                onCommand={async (command, statusSource, waitForSave) => {
                  return await runOptimisticInboxCommand(
                    message as InboxMessageListItem,
                    command,
                    statusSource,
                    waitForSave,
                  );
                }}
                onDraft={(instructions, signal) =>
                  manager.generateDraftForEmailMessage(
                    message.id,
                    instructions,
                    signal,
                  )
                }
                onReviseDraft={async (currentDraft, feedback, expectedUpdatedAt) => {
                  const result = await manager.generateDraftForEmailMessage(
                    message.id,
                    "",
                    undefined,
                    { currentDraft, feedback, expectedUpdatedAt },
                  );
                  if (result.ok) {
                    clearInboxCache();
                    await loadInbox();
                  }
                  return result;
                }}
                onDraftChange={handlePendingEmailDraftChange}
                onDraftReplyModeChange={handlePendingEmailDraftReplyModeChange}
                onRejectDraft={handleRejectPendingEmailDraft}
                onSaveDraft={handleSavePendingEmailDraft}
                onSendDraft={handleSendPendingEmailDraft}
                onManualDraftSaved={(draft) =>
                  mergeSavedEmailDraft(message.id, draft)
                }
                onTriageChange={(update) => saveMessageTriage(message as InboxMessageListItem, update)}
              />
            ))}
          </div>
        ) : null}
      </div>
      <CategoryManager
        variant="sheet"
        open={searchParams.get("manage") === "categories"}
        returnFocusRef={manageCategoriesButtonRef}
        onClose={() => {
          if (pathname !== "/inbox") return;
          const next = new URLSearchParams(searchParams.toString());
          next.delete("manage");
          if (manageCategoriesButtonRef.current?.closest(".om-inbox-refine-panel")) next.set("refine", "filters");
          next.delete("manageCategory");
          next.delete("manageRule");
          next.delete("manageView");
          next.delete("ruleMatch");
          next.delete("ruleValue");
          const query = next.toString();
          navigateClient(query ? `${pathname}?${query}` : pathname, {
            preserveState: true,
            replace: true,
          });
        }}
      />
      {composeOpen ? (
        <StandaloneMailboxPanel
          key={`compose:${searchParams.get("to") ?? ""}`}
          selectedAccountIds={mailAccountFilter}
          primaryAccountId={mailAccounts.primaryAccountId}
          initialMode="compose"
          initialRecipient={searchParams.get("to") ? { email: searchParams.get("to")!, displayName: searchParams.get("name") ?? undefined } : undefined}
          onClose={closeCompose}
          onDraftSaved={draftSaved}
        />
      ) : null}

      {emptyingTrash ? (
        <>
          <div
            className="om-sheet-overlay"
            aria-hidden="true"
            onClick={() => {
              if (!emptyTrashBusy) {
                setEmptyingTrash(false);
                setEmptyTrashError(null);
              }
            }}
          />
          <aside
            className="om-sheet om-confirm-delete-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-empty-trash-title"
          >
            <div className="om-sheet-header">
              <div>
                <h2 id="confirm-empty-trash-title">Empty trash</h2>
                <p className="quiet">
                  Permanently deletes every message currently in your trash from
                  Gmail. This cannot be undone.
                </p>
              </div>
              <button
                type="button"
                className="om-icon-button"
                aria-label="Cancel empty trash"
                onClick={() => {
                  if (!emptyTrashBusy) {
                    setEmptyingTrash(false);
                    setEmptyTrashError(null);
                  }
                }}
              >
                <X size={16} />
              </button>
            </div>
            <div className="om-sheet-body">
              <section className="om-detail-section">
                <p>
                  You are about to permanently delete{" "}
                  <strong>{trashCount}</strong> message
                  {trashCount === 1 ? "" : "s"} from Gmail.
                </p>
                <p className="quiet">
                  This removes the emails from Gmail permanently. Gmail&apos;s
                  30-day trash recovery does not apply.
                </p>
              </section>
              {emptyTrashError ? (
                <Banner tone="warning">{emptyTrashError}</Banner>
              ) : null}
            </div>
            <div className="om-sheet-footer">
              <button
                type="button"
                className="om-button om-button-secondary"
                disabled={emptyTrashBusy}
                onClick={() => {
                  setEmptyingTrash(false);
                  setEmptyTrashError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="om-button om-button-danger"
                disabled={emptyTrashBusy || trashCount === 0}
                onClick={() => void emptyTrash()}
              >
                {emptyTrashBusy ? "Deleting..." : "Empty trash"}
              </button>
            </div>
          </aside>
        </>
      ) : null}
    </>
  );
}

type IdleWindow = Window &
  typeof globalThis & {
    requestIdleCallback?: (
      callback: () => void,
      options?: { timeout?: number },
    ) => number;
    cancelIdleCallback?: (id: number) => void;
  };

function scheduleInboxIdle(callback: () => void) {
  if (typeof window === "undefined") return () => undefined;
  const idleWindow = window as IdleWindow;
  if (typeof idleWindow.requestIdleCallback === "function") {
    const id = idleWindow.requestIdleCallback(callback, { timeout: 1000 });
    return () => idleWindow.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(callback, 0);
  return () => window.clearTimeout(id);
}

function candidateInboxPrefetchQueries(
  active: InboxQuery,
  statuses: string[],
  categories: string[],
  labels: EmailLabelWithCounts[],
) {
  const statusIsSelected = (status: MailStatus) => statuses.includes(status) || statuses.includes("!" + status);
  const statusOrder = [
    ...visibleMailStatuses.filter(statusIsSelected),
    ...visibleMailStatuses.filter(status => !statusIsSelected(status)),
  ];
  const statusQueries = statusOrder.map(status =>
    inboxQueryForChipSelections(active, cycleInboxChip(statuses, status), categories));
  const customLabels = labels.filter(label => label.kind === "custom");
  const categoryIsSelected = (label: EmailLabelWithCounts) =>
    categories.includes(label.slug) || categories.includes("!" + label.slug);
  const categoryOrder = [
    ...customLabels.filter(categoryIsSelected),
    ...(categories.length < MAX_INBOX_CATEGORIES
      ? customLabels.filter(label => label.isPinned && !categoryIsSelected(label))
      : []),
  ];
  const categoryQueries = categoryOrder.map(label =>
    inboxQueryForChipSelections(active, statuses, cycleInboxChip(categories, label.slug)));
  const candidates = [
    inboxQueryForChipSelections(active, [], categories),
    inboxQueryForChipSelections(active, statuses, []),
    ...statusQueries.flatMap((query, index) => categoryQueries[index] ? [query, categoryQueries[index]] : [query]),
  ];

  const seen = new Set([inboxCacheKey(active)]);
  return candidates
    .filter((query) => {
      const key = inboxCacheKey(query);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);
}

export { countForLabel } from "./inbox/category-rail";
export { EmailThreadTimeline } from "./inbox/email-thread";
