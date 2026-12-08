import type { BulkMessageActionBody, BulkMessageActionResult } from "@/lib/api/email-messages";
import type { BulkEmailMessageAction, InboxMessageListItem, MailStatus } from "@/lib/types";
import type { InboxReadState } from "../inbox-read-state";
import { bulkSelectionIncludes, notUpdatedMessageIds, readTargets } from "./inbox-command-effects";
import { mailStatusForBulkAction } from "./inbox-fallback-projection";
import type { InboxBulkSelection } from "./inbox-types";

type MarkerAction = Extract<BulkEmailMessageAction, "flag" | "unflag" | "pin" | "unpin">;
const isReadAction = (action: BulkEmailMessageAction): action is "mark_read" | "mark_unread" =>
  action === "mark_read" || action === "mark_unread";
const isMarkerAction = (action: BulkEmailMessageAction): action is MarkerAction =>
  action === "flag" || action === "unflag" || action === "pin" || action === "unpin";

export type InboxBulkActionPorts<Snapshot> = {
  readState: InboxReadState;
  /** What the User has selected, and how many messages that is. */
  selection: InboxBulkSelection;
  selectedCount: number;
  /** A bulk action is already running. */
  busy: boolean;
  /** The messages the list shows, and every message loaded in the active page. */
  visibleMessages: InboxMessageListItem[];
  loadedMessages(): InboxMessageListItem[];
  /** The view a whole-query selection applies to, as the request carries it. */
  querySelection(): unknown;
  /** Asks the User to confirm a destructive action on `count` messages. */
  confirmDestructive(count: number): boolean;
  /** Whether moving messages to `status` takes them out of the view the User is looking at. */
  statusLeavesView(status: MailStatus): boolean;
  /** Whether snoozing (or unsnoozing) takes messages out of the view the User is looking at. */
  snoozeLeavesView?(action: "snooze" | "unsnooze"): boolean;
  /** Whether unmuting removes a conversation from the current view (the Muted view). */
  unmuteLeavesView?(): boolean;
  /** The optimistic changes. Each returns what `restore` needs to put the lists back. */
  applyReadState(action: "mark_read" | "mark_unread"): Snapshot;
  applyMarkerState(action: MarkerAction, messageIds: string[]): Snapshot;
  removeMessages(messageIds: string[]): Snapshot;
  restore(snapshot: Snapshot): void;
  fenceCaches(): void;
  reconcilePages(): void;
  save(body: BulkMessageActionBody & { selection?: unknown }): Promise<BulkMessageActionResult>;
  setBusy(action: BulkEmailMessageAction | null): void;
  clearSelection(): void;
  notify(message: { tone: "success" | "warning"; body: string; durationMs: number }): void;
  /** Refreshes the exact unread counts without collapsing the pages that are loaded. */
  refreshExactCounts(): Promise<void>;
  clearCache(): void;
  reload(): void;
  reloadInBackground(): void;
  refreshCategoryCounts(): void;
};

/**
 * Sequences a bulk action from the Inbox toolbar: confirm, apply the change on screen, save it, then
 * either keep it, correct it to what the server reports, or put everything back when the save fails.
 * What each step does to the lists is passed in; this decides the order and the failure handling.
 */
export function createInboxBulkActions<Snapshot>(ports: InboxBulkActionPorts<Snapshot>) {
  const { readState } = ports;

  async function run(action: BulkEmailMessageAction, options: { until?: string; labelId?: string } = {}) {
    if (ports.selectedCount === 0 || ports.busy) return;
    const { selection } = ports;
    // Only read changes can span a whole query; every other action needs the messages named.
    if (selection.mode === "query" && !isReadAction(action)) return;
    const readAction = isReadAction(action);
    const messageIds = selection.mode === "ids"
      ? [...new Set(Array.from(selection.ids).flatMap(id => {
          const message = ports.visibleMessages.find(message => message.id === id);
          return readAction && message ? readTargets(message).map(copy => copy.id) : [id];
        }))]
      : [];
    const destructive = action === "delete" || action === "mark_spam";
    if (destructive && !ports.confirmDestructive(ports.selectedCount)) return;
    const markerAction = isMarkerAction(action);
    const snoozeAction = action === "snooze" || action === "unsnooze";
    // Muting archives Inbox conversations and ends a snooze; unmuting leaves only the Muted view.
    const muteLeavesView = action === "mute"
      ? ports.statusLeavesView("done") || Boolean(ports.snoozeLeavesView?.("unsnooze"))
      : action === "unmute" && Boolean(ports.unmuteLeavesView?.());
    if (action === "snooze" && !options.until) return;
    if ((action === "add_category" || action === "remove_category") && !options.labelId) return;
    const targetMailStatus = mailStatusForBulkAction(action);
    const priorReadMutations = new Map(readState.mutations);
    const priorReadRequests = readAction ? Array.from(readState.pending.values()) : [];
    const readMutations = readAction ? ports.loadedMessages()
      .filter(message => bulkSelectionIncludes(selection, message.id))
      .flatMap(readTargets)
      .filter((message, index, targets) => targets.findIndex(target => target.id === message.id) === index)
      .map(message => readState.begin(message, action === "mark_unread")) : [];
    if (readAction) ports.fenceCaches();
    const optimistic: Snapshot | null = readAction
      ? ports.applyReadState(action)
      : markerAction
        ? ports.applyMarkerState(action, messageIds)
        : snoozeAction
          ? ports.snoozeLeavesView?.(action) ? ports.removeMessages(messageIds) : null
          : muteLeavesView
            ? ports.removeMessages(messageIds)
          : targetMailStatus && ports.statusLeavesView(targetMailStatus)
            ? ports.removeMessages(messageIds)
            : null;
    if (readAction) ports.reconcilePages();
    ports.setBusy(action);
    try {
      const requestSelection = selection.mode === "query"
        ? { selection: { mode: "query", query: ports.querySelection(), excludedMessageIds: Array.from(selection.excludedIds) } }
        : { messageIds };
      if (readAction) {
        // A choice that follows a failed one starts from what the failed one was changing from.
        await Promise.all(priorReadRequests);
        for (const mutation of readMutations) {
          const previous = priorReadMutations.get(mutation.message.id);
          if (previous?.succeeded === false) mutation.message = {
            ...mutation.message, isUnread: previous.message.isUnread, openedAt: previous.message.openedAt,
          };
        }
      }
      if (!readState.active) return;
      const payload = await ports.save({ action, ...requestSelection, confirmed: destructive || undefined, ...(options.until ? { until: options.until } : {}), ...(options.labelId ? { labelId: options.labelId } : {}) });
      if (!readState.active) return;
      if (readAction) {
        const notUpdated = notUpdatedMessageIds(payload);
        for (const mutation of readMutations) readState.settle(mutation, !notUpdated.has(mutation.message.id));
        ports.fenceCaches();
        ports.reconcilePages();
      }
      if (markerAction && optimistic && (payload.errors?.length || payload.skipped?.length)) {
        // Put the lists back, then apply the marker only to the messages that did change.
        ports.restore(optimistic);
        if (payload.updated?.length) ports.applyMarkerState(action, payload.updated);
      }
      const updated = payload.updatedCount ?? payload.updated?.length ?? 0;
      ports.notify({
        tone: payload.errors?.length ? "warning" : "success",
        body: `${updated} email${updated === 1 ? "" : "s"} updated.`,
        durationMs: 4000,
      });
      ports.clearSelection();
      if (readAction) {
        try {
          await ports.refreshExactCounts();
        } catch (error) {
          ports.notify({
            tone: "warning",
            body: `Read state was updated, but exact counts could not be refreshed: ${error instanceof Error ? error.message : String(error)}`,
            durationMs: 6000,
          });
        }
      } else {
        ports.clearCache();
        ports.reload();
      }
      ports.refreshCategoryCounts();
    } catch (error) {
      if (!readState.active) return;
      if (readAction) {
        for (const mutation of readMutations) readState.settle(mutation, false);
        ports.fenceCaches();
        ports.reconcilePages();
        ports.reloadInBackground();
      } else if (optimistic) ports.restore(optimistic);
      throw error;
    } finally {
      if (readState.active) ports.setBusy(null);
    }
  }

  return { run };
}
