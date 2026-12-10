import { processAgentMemoryBatch } from "../agent-memory-maintenance";
import { drainConnectedUpdates, drainConnectedUpdatesCalendar } from "../connected-updates-drain";
import { drainSentEmailLearning } from "../email-learning";
import { processDueEmailSends } from "../email-send-queue";
import { drainEmailTriage } from "../email-triage-drain";
import { drainExtensionCompanion } from "../extensions/companion";
import { drainExtensionMail } from "../extensions/mail-matcher";
import { drainManagerChats } from "../manager-chats-drain";
import { drainManagerRoutines } from "../manager-routines-drain";
import { drainMailSync } from "../mail-sync-drain";
import { drainNoteMemoryLearning } from "../note-memory-learning";
import { drainProjectReplies } from "../project-reply-refresh";
import { drainRecurringTasks } from "../recurring-tasks";
import queues from "./queues.json";
import type { DrainQueue, DrainResult } from "./runner";

type QueueName = keyof typeof queues;

/**
 * The one drain function per queue (ADR-0004). The `/api/cron/*` route for a
 * queue calls the same function, so the host process and the manual trigger
 * cannot diverge. Cadence, secrets and flags live in queues.json, which the
 * host install tooling also reads.
 */
const drains: Record<QueueName, (signal: AbortSignal) => Promise<DrainResult>> = {
  "agent-memory": () => processAgentMemoryBatch(),
  "mail-sync": (signal) => drainMailSync(signal),
  "email-send-queue": () => processDueEmailSends(),
  "connected-updates": (signal) => drainConnectedUpdates(signal),
  "connected-updates-calendar": () => drainConnectedUpdatesCalendar(),
  "email-triage": () => drainEmailTriage(),
  "manager-routines": () => drainManagerRoutines(),
  "recurring-tasks": (signal) => drainRecurringTasks(signal),
  "project-replies": (signal) => drainProjectReplies(signal),
  "manager-chats": () => drainManagerChats(),
  "note-memory-learning": (signal) => drainNoteMemoryLearning(signal),
  "extension-mail": (signal) => drainExtensionMail(signal),
  "extension-companion": (signal) => drainExtensionCompanion(signal),
  "email-learning": () => drainSentEmailLearning(),
};

export const BACKGROUND_DRAIN_SCHEDULE: readonly DrainQueue[] = (Object.keys(queues) as QueueName[]).map((name) => ({
  name,
  ...queues[name],
  drain: drains[name],
}));
