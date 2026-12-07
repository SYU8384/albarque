import { processAgentTaskBatch } from "./agent-background-tasks";
import { processManagerChatRun } from "./manager-chat-runs";

/**
 * The one chat and task recovery drain (ADR-0004). A waiting chat run takes the
 * tick; background agent tasks advance only when no chat was waiting. The
 * `/api/cron/manager-chats` route and the host Background drain both call this.
 */
export async function runManagerChatRecovery() {
  const foreground = await processManagerChatRun();
  const background = foreground.processed === 0 ? await processAgentTaskBatch() : { processed: 0 };
  return { ...foreground, background };
}

export async function drainManagerChats(): Promise<{ processed: number }> {
  const result = await runManagerChatRecovery();
  return { processed: result.processed + result.background.processed };
}
