import type { EmailMessageCommand, InboxMessageListItem, MailStatus } from "@/lib/types";
import type { InboxReadState } from "../inbox-read-state";
import { mailStatusAfterEmailCommand } from "@/lib/email-command-status";
import { getMessageTriage } from "./inbox-fallback-projection";

type MarkerCommand = Extract<EmailMessageCommand, "flag" | "unflag" | "pin" | "unpin">;
const isMarkerCommand = (command: EmailMessageCommand): command is MarkerCommand =>
  command === "flag" || command === "unflag" || command === "pin" || command === "unpin";
const isPinCommand = (command: EmailMessageCommand) => command === "pin" || command === "unpin";

export type InboxMessageCommandPorts<Snapshot> = {
  readState: InboxReadState;
  /** A pin or unpin for this message is already being saved. */
  isPinPending(messageId: string): boolean;
  setPinPending(messageId: string, pending: boolean): void;
  /** Records where list rows are, so a pin moving a row can animate from there. */
  captureLayout(): void;
  /** The optimistic changes. Each returns what `restore` needs, or `null` when there is nothing to put back. */
  applyMarker(message: InboxMessageListItem, command: MarkerCommand): Snapshot | null;
  removeMessages(messageIds: string[]): Snapshot;
  restore(snapshot: Snapshot): void;
  restorePin(message: InboxMessageListItem): void;
  /** Whether moving a message to `status` takes it out of the view the User is looking at. */
  statusLeavesView(status: MailStatus): boolean;
  /** Sends the command and returns the saved message. */
  send(message: InboxMessageListItem, command: EmailMessageCommand, statusSource?: InboxMessageListItem): Promise<InboxMessageListItem>;
  /** Tells the realtime listener that this change was applied here, so its echo is not applied twice. */
  holdRealtimeEcho(messageId: string): void;
  reconcileMarker(saved: InboxMessageListItem): void;
  /** Merges a saved status change into the pages, the open message and the cached detail. */
  mergeStatusResult(message: InboxMessageListItem, saved: InboxMessageListItem, headId: string): void;
  clearCache(): void;
  reloadInBackground(): void;
};

/**
 * Sequences one command on one Inbox message (flag, pin, archive, move and so on): show the change,
 * send it, then keep it, merge what the server saved, or put it back when the send fails. A pin
 * changes the order of the list, so it has its own guard against a second one and its own rollback.
 */
export function createInboxMessageCommands<Snapshot>(ports: InboxMessageCommandPorts<Snapshot>) {
  /**
   * `waitForSave` keeps a message that is leaving the view on screen until the save succeeds.
   * Resolves to the saved message, or nothing when a pin for the message is already in flight.
   */
  async function run(
    message: InboxMessageListItem,
    command: EmailMessageCommand,
    statusSource?: InboxMessageListItem,
    waitForSave = false,
  ): Promise<InboxMessageListItem | undefined> {
    const markerCommand = isMarkerCommand(command);
    // The same rule the server applies; Inbox commands always act on the whole conversation.
    const targetMailStatus = mailStatusAfterEmailCommand(command, getMessageTriage(message), { conversation: true });
    const pinCommand = isPinCommand(command);
    if (pinCommand && ports.isPinPending(message.id)) return;
    if (pinCommand) {
      ports.captureLayout();
      ports.setPinPending(message.id, true);
    }
    const optimistic: Snapshot | null = markerCommand
      ? ports.applyMarker(message, command)
      : !waitForSave && targetMailStatus && ports.statusLeavesView(targetMailStatus)
        ? ports.removeMessages([message.id])
        : null;
    try {
      const saved = await ports.send(message, command, statusSource);
      if (pinCommand) {
        ports.holdRealtimeEcho(message.id);
        ports.reconcileMarker(saved);
      } else {
        if (targetMailStatus) ports.mergeStatusResult(message, saved, saved.conversationHeadId ?? saved.id);
        ports.clearCache();
        ports.reloadInBackground();
      }
      return saved;
    } catch (error) {
      if (pinCommand && ports.readState.active) {
        ports.captureLayout();
        ports.restorePin(message);
      } else if (optimistic) {
        ports.restore(optimistic);
      }
      throw error;
    } finally {
      if (pinCommand) ports.setPinPending(message.id, false);
    }
  }

  return { run };
}
