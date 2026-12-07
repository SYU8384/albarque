import type { InboxMessageListItem } from "@/lib/types";
import type { InboxReadState } from "../inbox-read-state";
import { notUpdatedMessageIds, readTargets } from "./inbox-command-effects";

/**
 * What the Inbox read changes need from the surface around them. The sequencing is in
 * `createInboxReadChanges`; these are the cache, count, request and feedback steps it calls.
 */
export type InboxReadChangePorts = {
  readState: InboxReadState;
  /** Drops cached pages and counts that no longer match the optimistic read state. */
  fenceCaches(): void;
  /** Applies the read state to the pages on screen. */
  reconcilePages(): void;
  /** Reloads the visible page in the background. */
  refresh(): void;
  refreshCategoryCounts(): void;
  /** Moves the unread count of the categories a message carries. */
  adjustCategoryUnread(message: InboxMessageListItem, delta: number): void;
  /** Tells the realtime listener that a change was applied here, so its own echo is not applied twice. */
  holdRealtimeEcho(messageId: string): void;
  releaseRealtimeEcho(messageId: string): void;
  /** The request an explicit open sends for one delivery. */
  saveOpened(messageId: string): Promise<{ openedAt: string }>;
  /** The request an explicit read or unread choice sends for the deliveries it reaches. */
  saveReadState(action: "mark_read" | "mark_unread", messageIds: string[]): Promise<{ errors?: Array<{ messageId: string }>; skipped?: string[] }>;
  reportOpenFailed(): void;
  /** The key of the unread-only view to keep opened messages listed in, or null when no such view is active. */
  retainOpenedKey?(): string | null;
};

/**
 * Sequences the two ways a message's read state changes from the Inbox: the User choosing read or
 * unread, and opening a message marking it read. Both apply the change on screen first and roll it
 * back when the save fails; neither lets a response overwrite a newer choice.
 */
export function createInboxReadChanges(ports: InboxReadChangePorts) {
  const { readState } = ports;

  /** The User's explicit read or unread choice for a message and every copy it groups. */
  async function change(message: InboxMessageListItem, isUnread: boolean) {
    const targets = readTargets(message);
    // Explicit choices follow any pending automatic-open saves.
    const priorRequests = targets.flatMap(target => {
      const request = readState.pending.get(target.id);
      return request ? [request] : [];
    });
    await Promise.all(priorRequests);
    if (!readState.active) return;
    const mutations = targets.map(target => readState.begin(target, isUnread));
    ports.fenceCaches();
    ports.reconcilePages();
    try {
      const result = await ports.saveReadState(isUnread ? "mark_unread" : "mark_read", targets.map(target => target.id));
      if (!readState.active) return;
      const failed = notUpdatedMessageIds(result);
      for (const mutation of mutations) readState.settle(mutation, !failed.has(mutation.message.id));
      if (failed.size) throw new Error("Some email copies could not be updated. Try again.");
    } catch (error) {
      for (const mutation of mutations) if (mutation.succeeded === undefined) readState.settle(mutation, false);
      throw error;
    } finally {
      if (readState.active) {
        ports.fenceCaches();
        ports.reconcilePages();
        ports.refresh();
        ports.refreshCategoryCounts();
      }
    }
  }

  /** Opening a message marks each unread copy of it read, once, and rolls that back if the save fails. */
  function open(message: InboxMessageListItem) {
    for (const target of readTargets(message)) openDelivery(target);
  }

  function openDelivery(message: InboxMessageListItem) {
    if (message.isUnread !== true || readState.pending.has(message.id)) return;
    const mutation = readState.begin(message, false);
    const retainKey = ports.retainOpenedKey?.();
    if (retainKey) readState.retainOpened(message.id, retainKey);
    ports.adjustCategoryUnread(message, -1);
    ports.fenceCaches();
    ports.reconcilePages();
    ports.holdRealtimeEcho(message.id);
    const request: Promise<void> = ports.saveOpened(message.id)
      .then(({ openedAt }) => {
        if (!readState.active) return;
        if (readState.settle(mutation, true, openedAt)) {
          ports.fenceCaches();
          ports.reconcilePages();
        }
      })
      .catch(() => {
        if (!readState.active || !readState.settle(mutation, false)) return;
        ports.fenceCaches();
        ports.releaseRealtimeEcho(message.id);
        ports.adjustCategoryUnread(message, 1);
        ports.reconcilePages();
        ports.reportOpenFailed();
      })
      .finally(() => {
        if (readState.pending.get(message.id) === request) readState.pending.delete(message.id);
        if (!readState.active) return;
        // The post-save fetch owns a new revision and canonical count bundle.
        ports.refresh();
        ports.refreshCategoryCounts();
      });
    readState.pending.set(message.id, request);
  }

  return { change, open };
}
