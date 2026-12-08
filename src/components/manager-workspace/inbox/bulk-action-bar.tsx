"use client";

import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { AlarmClock, AlarmClockOff, ArrowDownUp, Bell, BellOff, Flag, MoreHorizontal, Pin, Tag } from "lucide-react";
import type { BulkEmailMessageAction, MailStatus } from "@/lib/types";
import type { InboxBulkSelection } from "./inbox-types";
import { pinEligibleInboxViews } from "./inbox-format";
import { ActionMenu } from "./action-menu";

function bulkMailStatusMoveActions(activeWorkflows: MailStatus[]): Array<{
  label: string;
  action: BulkEmailMessageAction;
  destination: MailStatus;
}> {
  const actions: Array<{
    label: string;
    action: BulkEmailMessageAction;
    destination: MailStatus;
  }> = [
    { label: "Important", action: "move_important", destination: "important" },
    { label: "FYI", action: "move_fyi", destination: "fyi" },
    { label: "Done", action: "move_done", destination: "done" },
  ];
  if (activeWorkflows.length && activeWorkflows.every(view => view === "suggestions" || view === "important")) return actions.filter(action => action.destination !== "important");
  return activeWorkflows.length === 1
    ? actions.filter((item) => item.destination !== activeWorkflows[0])
    : actions;
}

export function InboxBulkActionBar({
  mailStatusFilter,
  selectedCount,
  matchingCount,
  selectionMode,
  allMatchingSelected,
  busyAction,
  actionsTarget,
  contextActionsTarget,
  onSelectAllMatching,
  onClear,
  onAction,
  snoozeAction,
  onSnooze,
  muteAction,
  categories = [],
  onCategoryAction,
  onMoveToFolder,
}: {
  mailStatusFilter: MailStatus[];
  selectedCount: number;
  matchingCount: number | null;
  selectionMode: InboxBulkSelection["mode"];
  allMatchingSelected: boolean;
  actionsTarget?: HTMLElement | null;
  contextActionsTarget?: HTMLElement | null;
  busyAction: BulkEmailMessageAction | null;
  onSelectAllMatching: (checked: boolean) => void;
  onClear: () => void;
  onAction: (action: BulkEmailMessageAction) => void;
  /** "snooze" asks for a time through onSnooze; "unsnooze" (the Snoozed view) runs at once. */
  snoozeAction?: "snooze" | "unsnooze";
  onSnooze?: () => void;
  /** Mute or Unmute for the whole selection; left out when some selected conversation can't be muted. */
  muteAction?: "mute" | "unmute";
  /** The categories a selection can be added to or removed from. */
  categories?: Array<{ id: string; name: string }>;
  onCategoryAction?: (action: "add_category" | "remove_category", labelId: string) => void;
  /** Offered when every selected message is in one account that has folders or labels. */
  onMoveToFolder?: () => void;
}) {
  const tFilters = useTranslations("inboxFilters");
  const target = contextActionsTarget ?? actionsTarget;
  const selected = selectedCount > 0;
  const tInbox = useTranslations("inbox");
  const tSnooze = useTranslations("snooze");
  // Snooze moves conversations out of the list, so it sits beside Move rather than inside Mark.
  const snoozeButton = selectionMode === "ids" && snoozeAction && (snoozeAction === "unsnooze" || onSnooze) ? (
    <button type="button" className="om-button om-button-secondary" disabled={Boolean(busyAction)}
      onClick={() => snoozeAction === "unsnooze" ? onAction("unsnooze") : onSnooze?.()}>
      {snoozeAction === "unsnooze" ? <AlarmClockOff size={14} aria-hidden="true" /> : <AlarmClock size={14} aria-hidden="true" />}
      {snoozeAction === "unsnooze" ? tSnooze("unsnooze") : tSnooze("actionEllipsis")}
    </button>
  ) : null;
  const tMute = useTranslations("mute");
  // Mute, like Snooze, changes where later mail lands, so it sits beside Snooze rather than inside Mark.
  const muteButton = selectionMode === "ids" && muteAction ? (
    <button type="button" className="om-button om-button-secondary" disabled={Boolean(busyAction)}
      onClick={() => onAction(muteAction)}>
      {muteAction === "unmute" ? <Bell size={14} aria-hidden="true" /> : <BellOff size={14} aria-hidden="true" />}
      {tMute(muteAction)}
    </button>
  ) : null;
  const moveActions = bulkMailStatusMoveActions(mailStatusFilter);
  // Adding a category by hand works with or without AI, so it sits beside Move.
  const categoryMenu = selectionMode === "ids" && onCategoryAction && categories.length > 0 ? (
    <ActionMenu
      className="om-bulk-menu"
      viewportAnchor={target ? "start" : undefined}
      disabled={Boolean(busyAction)}
      icon={<Tag size={14} />}
      label={tInbox("messageActions.bulkCategory")}
      items={[
        ...categories.map((category) => ({
          key: `add:${category.id}`,
          label: tInbox("messageActions.bulkAddToCategory", { name: category.name }),
          className: "om-button om-button-secondary om-email-card-action",
          onSelect: () => onCategoryAction("add_category", category.id),
        })),
        ...categories.map((category) => ({
          key: `remove:${category.id}`,
          label: tInbox("messageActions.bulkRemoveFromCategory", { name: category.name }),
          className: "om-button om-button-secondary om-email-card-action",
          onSelect: () => onCategoryAction("remove_category", category.id),
        })),
      ]}
    />
  ) : null;
  const busyLabel =
    busyAction === "mark_read" || busyAction === "mark_unread"
      ? `Marking ${selectedCount}...`
      : null;

  const pinItems = selectionMode === "ids" &&
    mailStatusFilter.length > 0 &&
    mailStatusFilter.every((workflow) => pinEligibleInboxViews.has(workflow))
    ? (["pin", "unpin"] as const).map((action) => ({
        key: action,
        label: action === "pin" ? "Pin" : "Unpin",
        className: "om-button om-button-secondary om-email-card-action",
        onSelect: () => onAction(action),
      }))
    : [];

  const controls = selected ? (
        <div className="om-inbox-bulk-controls">
          {selectionMode === "ids" ? (
            <ActionMenu
              className="om-bulk-menu"
              viewportAnchor={target ? "start" : undefined}
              disabled={Boolean(busyAction)}
              icon={<ArrowDownUp size={14} />}
              label={tInbox("queues.move")}
              items={[
                ...moveActions.map((action) => ({
                  key: action.action,
                  label: tInbox(`classification.workflows.${action.destination}`),
                  className: "om-button om-button-secondary om-email-card-action",
                  onSelect: () => onAction(action.action),
                })),
                ...(onMoveToFolder ? [{
                  key: "move-to-folder",
                  label: tFilters("moveToFolder"),
                  className: "om-button om-button-secondary om-email-card-action",
                  onSelect: onMoveToFolder,
                }] : []),
              ]}
            />
          ) : null}
          {categoryMenu}
          {snoozeButton}
          {muteButton}
          <ActionMenu
            className="om-bulk-menu"
              viewportAnchor={target ? "start" : undefined}
            disabled={Boolean(busyAction)}
            label="Mark"
            items={[
              {
                key: "mark_read",
                label: "Read",
                className: "om-button om-button-secondary om-email-card-action",
                onSelect: () => onAction("mark_read"),
              },
              {
                key: "mark_unread",
                label: "Unread",
                className: "om-button om-button-secondary om-email-card-action",
                onSelect: () => onAction("mark_unread"),
              },
              ...(selectionMode === "ids"
                ? [
                    {
                      key: "flag",
                      label: "Flag",
                      className:
                        "om-button om-button-secondary om-email-card-action",
                      onSelect: () => onAction("flag" as const),
                    },
                    {
                      key: "unflag",
                      label: "Unflag",
                      className:
                        "om-button om-button-secondary om-email-card-action",
                      onSelect: () => onAction("unflag" as const),
                    },
                  ]
                : []),
              ...pinItems,
            ]}
          />
          {selectionMode === "ids" && contextActionsTarget ? (
            <>
              <button type="button" className="om-button om-button-danger" disabled={Boolean(busyAction)} onClick={() => onAction("mark_spam")}>Mark as spam</button>
              <button type="button" className="om-button om-button-danger" disabled={Boolean(busyAction)} onClick={() => onAction("delete")}>Delete</button>
            </>
          ) : null}
          {selectionMode === "ids" && !contextActionsTarget ? (
            <ActionMenu
              className="om-bulk-menu"
              disabled={Boolean(busyAction)}
              icon={<MoreHorizontal size={14} />}
              label="More"
              viewportAnchor={target ? "start" : undefined}
              items={[
                {
                  key: "mark_spam",
                  label: "Mark as spam",
                  className: "om-button om-button-danger om-email-card-action",
                  onSelect: () => onAction("mark_spam"),
                },
                {
                  key: "delete",
                  label: "Delete",
                  className: "om-button om-button-danger om-email-card-action",
                  onSelect: () => onAction("delete"),
                },
              ]}
            />
          ) : null}
          <button
            type="button"
            className="om-button om-button-secondary om-email-card-action"
            disabled={Boolean(busyAction)}
            onClick={onClear}
          >
            Clear
          </button>
        </div>
      ) : null;

  return (
    <div
      className="om-inbox-bulk-bar"
      role="toolbar"
      aria-label="Bulk email actions"
    >
      <label>
        <input
          type="checkbox"
          checked={matchingCount !== null && matchingCount > 0 && allMatchingSelected}
          disabled={Boolean(busyAction) || matchingCount === null || matchingCount === 0}
          onChange={(event) => onSelectAllMatching(event.target.checked)}
        />
        {busyLabel ??
          (selected
            ? `${selectedCount}${selectionMode === "query" ? " matching" : ""} selected`
            : matchingCount === null ? "Updating counts…" : `Select all ${matchingCount} matching`)}
      </label>
      {target ? createPortal(controls, target) : controls}
    </div>
  );
}
