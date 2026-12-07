"use client";

import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowDownUp, Flag, Mail, Search, SlidersHorizontal, X } from "lucide-react";
import { NestedBackButton } from "@/components/primitives/NestedBack";
import { localizedCopy } from "@/lib/preferences";
import type { EmailTriageFlag, EmailTriagePriority, InboxSort } from "@/lib/types";
import { emailTriagePriorities, formatTriageLabel } from "./inbox-format";
import styles from "./inbox-controls.module.css";


export function V2InboxFilters({
  heading,
  trackingOnly = false,
  actions,
  messageActions,
  searchControls,
  selectionControls,
  advancedSearchRef,
  directAdvancedSearch = false,
  mailboxControl,
  mailboxFilters,
  mailboxLabel = "Inbox",
  mailboxFilterCount = 0,
  phoneFilterCount = 0,
  flagFilter,
  flaggedOnly,
  unreadOnly,
  liveUpdateNotice,
  hasSearchFilter,
  priorityFilter,
  searchInput,
  sortOrder,
  refineOpen,
  onRefineOpen,
  onRefineClose,
  onFlag,
  onFlagged,
  onUnread,
  onPriority,
  onSearchInput,
  onSearchClear,
  onSort,
  onClear,
}: {
  heading?: ReactNode;
  trackingOnly?: boolean;
  actions?: ReactNode;
  messageActions?: ReactNode;
  searchControls?: ReactNode;
  selectionControls?: ReactNode;
  advancedSearchRef?: Ref<HTMLDivElement>;
  directAdvancedSearch?: boolean;
  mailboxControl?: ReactNode;
  mailboxFilters?: ReactNode;
  mailboxLabel?: string;
  mailboxFilterCount?: number;
  /** Active filters hidden behind the phone Filters button (chips, toggles, sort, accounts). */
  phoneFilterCount?: number;
  flagFilter: EmailTriageFlag | "all";
  flaggedOnly: boolean;
  unreadOnly: boolean;
  liveUpdateNotice: boolean;
  hasSearchFilter: boolean;
  priorityFilter: EmailTriagePriority | "all";
  searchInput: string;
  searchQuery: string;
  sortOrder: InboxSort;
  refineOpen: boolean;
  onRefineOpen: () => void;
  onRefineClose: () => void;
  onFlag: (value: EmailTriageFlag | "all") => void;
  onFlagged: (value: boolean) => void;
  onUnread: (value: boolean) => void;
  onPriority: (value: EmailTriagePriority | "all") => void;
  onSearchInput: (value: string) => void;
  onSearchClear: () => void;
  onSort: (value: InboxSort) => void;
  onClear: () => void;
}) {
  const tq = useTranslations("inbox.queues");
  const locale = useLocale();
  const advancedSearchLabel = locale === "ja" ? "詳細検索" : locale === "zh-CN" ? "高级搜索" : "Advanced search";
  const onRefineCloseRef = useRef(onRefineClose);
  onRefineCloseRef.current = onRefineClose;
  const refineTriggerRef = useRef<HTMLButtonElement | null>(null);
  const refineCloseRef = useRef<HTMLButtonElement | null>(null);
  const refineShellRef = useRef<HTMLDivElement | null>(null);
  // Phones (≤600px) keep mailbox, search and Compose on screen and fold the rest behind Filters.
  const [phoneFiltersOpen, setPhoneFiltersOpen] = useState(false);
  const [compactRefinePresentation, setCompactRefinePresentation] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 900px)").matches,
  );
  const refineFilterCount = mailboxFilters ? mailboxFilterCount : [

    priorityFilter !== "all",
    flagFilter !== "all",
  ].filter(Boolean).length;
  const secondaryFilterCount = [
    priorityFilter !== "all",
    flagFilter !== "all",
    flaggedOnly,
    unreadOnly,
    hasSearchFilter,
  ].filter(Boolean).length;

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia("(max-width: 900px)");
    const update = () => setCompactRefinePresentation(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (!refineOpen) return undefined;
    const trigger = refineTriggerRef.current;
    const previousOverflow = document.body.style.overflow;
    if (compactRefinePresentation) document.body.style.overflow = "hidden";
    const focusTimer = compactRefinePresentation
      ? window.setTimeout(() => refineCloseRef.current?.focus(), 0)
      : undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        !compactRefinePresentation &&
        !refineShellRef.current?.contains(event.target as Node)
      ) {
        onRefineCloseRef.current();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onRefineCloseRef.current();
      }
    };
    if (!compactRefinePresentation)
      document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      if (focusTimer !== undefined) window.clearTimeout(focusTimer);
      if (compactRefinePresentation)
        document.body.style.overflow = previousOverflow;
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.setTimeout(() => trigger?.focus(), 0);
    };
  }, [compactRefinePresentation, refineOpen]);


  if (trackingOnly) return <div className="om-inbox-controls"><div className="om-inbox-toolbar-actions">{heading}{actions}</div></div>;
  const quickFilters = (
    // Drafts and Sent have no flags or unread state: the toggles stay in place, disabled.
    <div className="om-inbox-quick-filters" aria-label="Quick Inbox filters">
        <span className="om-inbox-quick-filter">
          <button
            type="button"
            className={
              flaggedOnly
                ? "om-inbox-quick-filter-toggle active"
                : "om-inbox-quick-filter-toggle"
            }
            aria-label="Flagged"
            aria-describedby="inbox-flagged-filter-tooltip"
            aria-pressed={flaggedOnly}
            disabled={Boolean(mailboxFilters)}
            onClick={() => onFlagged(!flaggedOnly)}
          >
            <Flag size={16} fill={flaggedOnly ? "currentColor" : "none"} />
          </button>
          <span
            id="inbox-flagged-filter-tooltip"
            className="om-inbox-quick-filter-tooltip"
            role="tooltip"
          >
            Flagged
          </span>
        </span>
        <span className="om-inbox-quick-filter">
          <button
            type="button"
            className={
              unreadOnly
                ? "om-inbox-quick-filter-toggle active"
                : "om-inbox-quick-filter-toggle"
            }
            aria-label="Unread"
            aria-describedby="inbox-unread-filter-tooltip"
            aria-pressed={unreadOnly}
            disabled={Boolean(mailboxFilters)}
            onClick={() => onUnread(!unreadOnly)}
          >
            <Mail size={16} />
          </button>
          <span
            id="inbox-unread-filter-tooltip"
            className="om-inbox-quick-filter-tooltip"
            role="tooltip"
          >
            Unread
          </span>
        </span>
        {flagFilter !== "all" ? (
          <button type="button" className="om-filter-chip active" aria-label={`Clear signal filter: ${formatTriageLabel(flagFilter)}`} onClick={() => onFlag("all")}>
            {formatTriageLabel(flagFilter)} <X size={13} />
          </button>
        ) : null}
      </div>
  );
  const refineControl = (
    <div ref={refineShellRef} className={`om-inbox-refine-control${mailboxFilters ? " is-mailbox-refine" : ""}`} aria-label={!directAdvancedSearch && !mailboxFilters && secondaryFilterCount ? "Active filters" : undefined}>
        <button
          ref={refineTriggerRef}
          type="button"
          className="om-button om-button-secondary om-inbox-refine-trigger"
          aria-expanded={refineOpen}
          aria-controls="inbox-refine-panel"
          aria-label={directAdvancedSearch ? advancedSearchLabel : undefined}
          onClick={refineOpen ? onRefineClose : onRefineOpen}
        >
          {directAdvancedSearch ? <Search size={15} /> : <ArrowDownUp size={15} />}
          <span className="om-inbox-refine-label">{directAdvancedSearch ? advancedSearchLabel : tq("filters")}</span>
          <span className="om-refine-count" aria-hidden={refineFilterCount === 0 ? true : undefined}
            style={refineFilterCount === 0 ? { visibility: "hidden" } : undefined}>{refineFilterCount}</span>
        </button>
        <div
          className="om-inbox-refine-shell"
          data-open={refineOpen ? "true" : "false"}
        >
          <div
            className="om-inbox-refine-overlay"
            aria-hidden="true"
            onClick={onRefineClose}
          />
          <section
            id="inbox-refine-panel"
            className="om-inbox-refine-panel"
            role={refineOpen ? "dialog" : undefined}
            aria-modal={
              refineOpen && compactRefinePresentation ? "true" : undefined
            }
            aria-labelledby={refineOpen ? "inbox-refine-title" : undefined}
          >
            <div className="om-inbox-refine-header">
              <div>
                <span>{mailboxLabel}</span>
                <h2 id="inbox-refine-title">{mailboxFilters ? `Filter ${mailboxLabel.toLowerCase()}` : directAdvancedSearch ? advancedSearchLabel : tq("filters")}</h2>
              </div>
              <NestedBackButton
                destination="inboxRefine"
                buttonRef={refineCloseRef}
                onBack={onRefineClose}
                className="om-inbox-refine-back"
                iconSize={18}
              />
            </div>

            {mailboxFilters ?? (!directAdvancedSearch && <div className="om-inbox-utility-row">
              <div
                className="om-inbox-filter-controls"
                aria-label="Inbox filters"
              >
                <label>
                  <span>Sort</span>
                  <select
                    value={sortOrder}
                    onChange={(event) =>
                      onSort(event.target.value as InboxSort)
                    }
                  >
                    <option value="newest">Newest first</option>
                    <option value="priority">Priority first</option>
                  </select>
                </label>
                <label>
                  <span>Priority</span>
                  <select
                    value={priorityFilter}
                    onChange={(event) =>
                      onPriority(
                        event.target.value as EmailTriagePriority | "all",
                      )
                    }
                  >
                    <option value="all">All</option>
                    {emailTriagePriorities.map((priority) => (
                      <option key={priority} value={priority}>
                        {formatTriageLabel(priority)}
                      </option>
                    ))}
                  </select>
                </label>
                {secondaryFilterCount > 0 ? (
                  <button
                    type="button"
                    className="om-button om-button-secondary om-email-card-action"
                    onClick={onClear}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>)}
            {refineOpen && advancedSearchRef && <div ref={advancedSearchRef} />}
          </section>
        </div>
      </div>
  );
  const phoneFiltersToggle = (
    <button
      type="button"
      className="om-button om-button-secondary om-inbox-phone-filters-toggle"
      aria-expanded={phoneFiltersOpen}
      aria-controls="inbox-phone-filters"
      aria-label={(phoneFiltersOpen
        ? localizedCopy(locale, "Hide filters", "隐藏筛选", "フィルターを隠す")
        : localizedCopy(locale, "Show filters", "显示筛选", "フィルターを表示"))
        + (phoneFilterCount > 0 ? ` (${phoneFilterCount})` : "")}
      onClick={() => setPhoneFiltersOpen(open => !open)}
    >
      <SlidersHorizontal size={15} aria-hidden="true" />
      {tq("filters")}
      {phoneFilterCount > 0 ? <span className="om-refine-count">{phoneFilterCount}</span> : null}
    </button>
  );
  const sortControl = (
    <select className={`${styles.sort} om-inbox-sort`} aria-label={localizedCopy(locale, "Sort", "排序", "並べ替え")}
      // Drafts and Sent are always newest first.
      disabled={Boolean(mailboxFilters)}
      value={mailboxFilters ? "newest" : sortOrder} onChange={event => onSort(event.target.value as InboxSort)}>
      <option value="newest">{localizedCopy(locale, "Newest first", "最新优先", "新しい順")}</option>
      <option value="priority">{localizedCopy(locale, "Priority first", "优先级顺序", "優先度順")}</option>
    </select>
  );

  return (
    <div className="om-inbox-controls" id="inbox-phone-filters"
      data-phone-filters={directAdvancedSearch ? (phoneFiltersOpen ? "open" : "closed") : undefined}>
      {liveUpdateNotice ? <span className="om-inbox-live-update" role="status">Inbox updated.</span> : null}
      <div className={`${styles.toolbar} om-inbox-control-toolbar${directAdvancedSearch ? " om-inbox-control-toolbar-compact" : ""}`} role="group" aria-label="Inbox toolbar">
        {heading ? <div className={directAdvancedSearch ? "om-sr-only" : "om-inbox-toolbar-heading"}>{heading}</div> : null}
        <div className="om-inbox-toolbar-filters">
          {!searchControls && <div className="om-inbox-search">
            <label className="om-inbox-search-field">
              <input
                aria-label="Search mail"
                type="search"
                value={searchInput}
                onChange={(event) => onSearchInput(event.target.value)}
                placeholder="Sender, subject, body, or attachment"
              />
              {searchInput ? (
                <button type="button" className="om-inbox-search-clear" aria-label="Clear search" onClick={onSearchClear}>
                  <X size={14} />
                </button>
              ) : null}
            </label>
          </div>}
          {!directAdvancedSearch && quickFilters}
          {mailboxControl}
          {directAdvancedSearch ? <>{phoneFiltersToggle}{quickFilters}{sortControl}</> : refineControl}
        </div>
        {messageActions}
        {directAdvancedSearch ? <div className={`om-inbox-search-row ${styles.searchGroup}`}>
          {searchControls}
          {refineControl}
        </div> : null}
        {actions ? <div className="om-inbox-toolbar-actions" role="group" aria-label="Mailbox actions">{actions}</div> : null}
      </div>
      {!directAdvancedSearch && searchControls}
      {selectionControls}
    </div>
  );
}
