"use client";

import { useId, useMemo, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { ChevronDown, Pin, PinOff, Plus, RotateCcw, Settings2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { EmailLabelWithCounts, InboxViewCounts, MailStatus } from "@/lib/types";
import { MAX_INBOX_CATEGORIES, visibleMailStatuses } from "@/lib/inbox-query";
import { cycleInboxChip } from "./inbox-filter-params";
import { setSidebarSectionOpen, useSidebarSectionOpen } from "@/components/chrome/sidebar-inbox-slot";

/** The drag data type an Inbox row carries: a JSON array of message ids. */
export const INBOX_MESSAGE_DRAG_TYPE = "application/x-albarque-message-ids";

/** Categories shown before "Show all" when none are pinned. */
const UNPINNED_PREVIEW = 6;
/** From this many categories on, the list offers a filter box. */
const FILTER_THRESHOLD = 10;

/**
 * What a click on a sidebar entry selects. A plain click shows only that entry, or clears it when it
 * is already the only one. Ctrl or ⌘-click keeps the include, exclude, clear cycle of the filter chips.
 */
export function nextFolderSelection(selections: string[], value: string, combine: boolean) {
  if (combine) return cycleInboxChip(selections, value);
  return selections.length === 1 && selections[0] === value ? [] : [value];
}

/** Reads the message ids an Inbox row drag carries, or none for any other drag. */
export function draggedMessageIds(transfer: Pick<DataTransfer, "getData" | "types"> | null) {
  if (!transfer || !Array.from(transfer.types ?? []).includes(INBOX_MESSAGE_DRAG_TYPE)) return [];
  try {
    const value = JSON.parse(transfer.getData(INBOX_MESSAGE_DRAG_TYPE)) as unknown;
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
  } catch {
    return [];
  }
}

export function InboxFolderNav({ statuses, categories, labels, counts, openCounts, onStatuses, onCategories, onIntent, onManage, onCreate, onPin, pendingPinIds, onDropMessages }: {
  statuses: string[];
  categories: string[];
  labels: EmailLabelWithCounts[];
  counts: InboxViewCounts | null;
  openCounts?: InboxViewCounts | null;
  onStatuses: (next: string[]) => void;
  onCategories: (next: string[]) => void;
  onIntent: (statuses: string[], categories: string[]) => void;
  onManage: (button: HTMLButtonElement) => void;
  onCreate: (button: HTMLButtonElement) => void;
  /** Pinning and dropping mail on a category are offered only on the Inbox page. */
  onPin?: (label: EmailLabelWithCounts) => void;
  pendingPinIds?: Set<string>;
  onDropMessages?: (label: EmailLabelWithCounts, messageIds: string[]) => void;
}) {
  const locale = useLocale();
  const copy = useTranslations("inboxFilters");
  const statusCopy = useTranslations("inbox.classification.workflows");
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const idPrefix = useId();
  const statusOpen = useSidebarSectionOpen("mailStatus");
  const categoriesOpen = useSidebarSectionOpen("categories");

  const customLabels = useMemo(() => labels.filter(label => label.kind === "custom"), [labels]);
  const filtering = query.trim().length > 0;
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(locale);
    if (needle) return customLabels.filter(label => label.name.toLocaleLowerCase(locale).includes(needle));
    const pinned = customLabels.filter(label => label.isPinned);
    const chosen = (label: EmailLabelWithCounts) => categories.includes(label.slug) || categories.includes("!" + label.slug);
    const always = customLabels.filter(label => label.isPinned || chosen(label));
    if (expanded) return [...always, ...customLabels.filter(label => !always.includes(label))];
    return pinned.length > 0 ? always : [...always, ...customLabels.filter(label => !always.includes(label)).slice(0, Math.max(0, UNPINNED_PREVIEW - always.length))];
  }, [categories, customLabels, expanded, locale, query]);
  const hiddenCount = customLabels.length - shown.length;

  const formatCount = (count: number | undefined) => count === undefined ? "" : count > 999 ? "999+" : count.toLocaleString(locale);
  const isCombine = (event: ReactMouseEvent) => event.metaKey || event.ctrlKey;

  function entry(value: string, label: string, count: number | undefined, selections: string[], select: (event: ReactMouseEvent) => void, prefetch: () => void, extra?: { unread?: number; drop?: EmailLabelWithCounts; atLimit?: boolean; tone?: string }) {
    const included = selections.includes(value);
    const excluded = selections.includes("!" + value);
    const drop = onDropMessages ? extra?.drop : undefined;
    return <button type="button" key={value}
      className={"om-inbox-folder" + (included ? " is-included" : "") + (excluded ? " is-excluded" : "") + (drop && dropTarget === drop.id ? " is-drop-target" : "")}
      aria-label={label}
      aria-describedby={count === undefined ? undefined : `${idPrefix}-${value}-count`}
      aria-pressed={included ? true : excluded ? "mixed" : false}
      disabled={extra?.atLimit}
      title={copy("folderHint")}
      onClick={select}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onDragOver={drop ? (event: DragEvent) => {
        if (!Array.from(event.dataTransfer.types).includes(INBOX_MESSAGE_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropTarget(drop.id);
      } : undefined}
      onDragLeave={drop ? () => setDropTarget(current => current === drop.id ? null : current) : undefined}
      onDrop={drop ? (event: DragEvent) => {
        const ids = draggedMessageIds(event.dataTransfer);
        setDropTarget(null);
        if (!ids.length) return;
        event.preventDefault();
        onDropMessages?.(drop, ids);
      } : undefined}>
      <span className="om-inbox-folder-marker" aria-hidden="true">{included ? "+" : excluded ? "−" : ""}</span>
      {/* Albarque's own sorting carries a coloured mark; the mailbox's places carry grey icons. */}
      <span className="om-inbox-folder-mark" data-tone={extra?.tone ?? "category"} aria-hidden="true" />
      <span className="om-inbox-folder-name">{label}</span>
      {extra?.unread ? <span className="om-inbox-folder-dot" aria-hidden="true" /> : null}
      <span id={`${idPrefix}-${value}-count`} className="om-inbox-folder-count">{formatCount(count)}</span>
    </button>;
  }

  function reset(selected: string[], clear: () => void, name: string) {
    return selected.length ? <button type="button" className="om-icon-button om-inbox-folder-action" aria-label={`${copy("resetFilter")}: ${name}`} title={copy("resetFilter")} onClick={clear}>
      <RotateCcw size={13} aria-hidden="true" />
    </button> : null;
  }

  function toggle(section: string, open: boolean, id: string, name: string) {
    return <button type="button" className="om-inbox-folder-toggle" aria-expanded={open} aria-controls={`${idPrefix}-${section}`}
      onClick={() => setSidebarSectionOpen(section, !open)}>
      <ChevronDown size={13} aria-hidden="true" className="om-inbox-folder-chevron" />
      <span id={id}>{name}</span>
    </button>;
  }

  return <div className="om-inbox-folders">
    <div role="group" aria-labelledby="om-inbox-folders-status" className="om-inbox-folder-group" data-open={statusOpen}>
      <div className="om-inbox-folder-heading">
        {toggle("mailStatus", statusOpen, "om-inbox-folders-status", copy("mailStatus"))}
        {reset(statuses, () => onStatuses([]), copy("mailStatus"))}
      </div>
      <div id={`${idPrefix}-mailStatus`} className="om-inbox-folder-list" hidden={!statusOpen}>
      {visibleMailStatuses.map(status => {
        const openNeedsAction = status === "suggestions" && openCounts && counts;
        const count = openNeedsAction ? openCounts.suggestions : status === "fyi" && counts ? counts.fyi + counts.waiting : counts?.[status as MailStatus];
        return entry(status, statusCopy(status), count, statuses,
          event => onStatuses(nextFolderSelection(statuses, status, isCombine(event))),
          () => onIntent(nextFolderSelection(statuses, status, false), categories),
          { unread: openNeedsAction ? counts.suggestions : undefined, tone: status });
      })}
      </div>
    </div>
    <div role="group" aria-labelledby="om-inbox-folders-categories" className="om-inbox-folder-group" data-open={categoriesOpen}>
      <div className="om-inbox-folder-heading">
        {toggle("categories", categoriesOpen, "om-inbox-folders-categories", copy("categories"))}
        {reset(categories, () => onCategories([]), copy("categories"))}
        <button type="button" className="om-icon-button om-inbox-folder-action" aria-label={copy("newCategory")} title={copy("newCategory")} onClick={event => onCreate(event.currentTarget)}>
          <Plus size={14} aria-hidden="true" />
        </button>
        <button type="button" className="om-icon-button om-inbox-folder-action" aria-label={copy("manage")} title={copy("manage")} onClick={event => onManage(event.currentTarget)}>
          <Settings2 size={14} aria-hidden="true" />
        </button>
      </div>
      <div id={`${idPrefix}-categories`} className="om-inbox-folder-list" hidden={!categoriesOpen}>
      {customLabels.length >= FILTER_THRESHOLD ? <input type="search" className="om-input om-inbox-folder-filter" value={query} placeholder={copy("filterCategories")} aria-label={copy("filterCategories")} onChange={event => setQuery(event.target.value)} /> : null}
      {customLabels.length === 0 ? <p className="om-inbox-folder-empty">{copy("noCategoriesYet")}</p> : null}
      {filtering && shown.length === 0 ? <p className="om-inbox-folder-empty">{copy("noMatchingCategories")}</p> : null}
      {shown.map(label => {
        const selected = categories.includes(label.slug) || categories.includes("!" + label.slug);
        return <div key={label.id} className="om-inbox-folder-row">
          {entry(label.slug, label.name, Math.max(0, label.counts.unread), categories,
            event => onCategories(nextFolderSelection(categories, label.slug, isCombine(event))),
            () => onIntent(statuses, nextFolderSelection(categories, label.slug, false)),
            { drop: label, atLimit: !selected && categories.length >= MAX_INBOX_CATEGORIES })}
          {onPin ? <button type="button" className={"om-icon-button om-inbox-folder-pin" + (label.isPinned ? " is-pinned" : "")}
            aria-label={copy("pinCategory", { category: label.name })} aria-pressed={label.isPinned}
            disabled={pendingPinIds?.has(label.id)} onClick={() => onPin(label)}>
            {label.isPinned ? <Pin size={13} aria-hidden="true" /> : <PinOff size={13} aria-hidden="true" />}
          </button> : null}
        </div>;
      })}
      {!filtering && (hiddenCount > 0 || expanded) && customLabels.length > 0 ? <button type="button" className="om-inbox-folder-more" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? copy("showFewerCategories") : copy("showAllCategories", { count: customLabels.length })}
      </button> : null}
      </div>
    </div>
  </div>;
}
