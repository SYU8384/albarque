import { processContactReconciliation } from "./contact-reconciliation";
import { processEmailActionJobs } from "./email-action-jobs";
import { refreshLlmHealthIfDue } from "./llm-admin-store";
import { processProactiveEmails } from "./manager-updates";
import { processProactiveActionJobs } from "./manager-updates-actions";
import { processProactiveDraftJobs } from "./manager-updates-drafts";
import { processMemoryContactJobs } from "./memory-contact-proposals";
import { processAffiliationDiscovery } from "./affiliation-discovery";
import { processMemoryReconciliationJobs } from "./memory-reconciliation";
import { learnRecurringContext } from "./recurring-context";
import { processCalendarDeleteOutbox, reconcileLinkedGoogleTasks } from "./task-integrations";
import { claimTaskReconcileBackstop } from "./task-reconcile-throttle";

/** A step that fails is logged with a short code, so its failure is not silent, and never stops the other steps. */
function logged<T>(step: string, fallback: T) {
  return (error: unknown): T => {
    const code = error instanceof Error && /^[A-Z][A-Z0-9_]{4,99}$/.test(error.message) ? error.message : "STEP_FAILED";
    console.error(`[manager-routines] step=${step} outcome=error code=${code}`);
    return fallback;
  };
}

/**
 * The one manager-routines drain (ADR-0004), moved unchanged from the
 * `/api/cron/manager-routines` route so that route and the host Background
 * drain run the same steps in the same order with the same gates.
 *
 * The elapsed-time gates were sized for a 300-second function. They are kept
 * as they are: they also decide which optional step runs on a given tick, and
 * changing that is a behaviour change, not part of moving the work.
 */
export async function runManagerRoutines(now: () => number = Date.now): Promise<Record<string, unknown>> {
  const startedAt = now();
  // User-requested drafts get the existing five-minute recovery cadence.
  // A claimed draft uses this run; scheduled work waits for the next tick so
  // its 120-second deadline cannot crowd the rest.
  const proactiveDrafts = await processProactiveDraftJobs().catch(logged("proactive_drafts", []));
  if (proactiveDrafts.length) return { proactiveDrafts, deferred: true };
  const llmHealth = await refreshLlmHealthIfDue().catch(() => ({ checked: false, error: "health_unavailable" }));
  const proactive = await processProactiveEmails(1).catch((error) => {
    console.error("[cron/manager-routines] Updates failed", { message: error instanceof Error ? error.message : String(error) });
    return { error: "updates_unavailable" };
  });
  const proactiveActions = await processProactiveActionJobs().catch(logged("updates_actions", { error: "updates_actions_unavailable" }));
  let actionJobs = { processed: 0 };
  try {
    actionJobs = await processEmailActionJobs(3);
  } catch (error) {
    console.error("[cron/manager-routines] requested email actions failed", { message: error instanceof Error ? error.message : String(error) });
  }
  // Daily global backstop for Google-side task drift and the calendar delete
  // outbox. The activity trigger in /api/work/overview covers active users;
  // this sweep catches everyone else and retries. Self-throttled via
  // runtime_job_state so the five-minute cadence costs nothing.
  let taskReconcile: { claimed: boolean; reconcile?: unknown; calendarDeletes?: unknown } = { claimed: false };
  try {
    if (await claimTaskReconcileBackstop()) {
      const reconcile = await reconcileLinkedGoogleTasks(100);
      const calendarDeletes = await processCalendarDeleteOutbox(100);
      taskReconcile = { claimed: true, reconcile, calendarDeletes };
    }
  } catch (error) {
    console.error("[cron/manager-routines] task reconcile backstop failed", { message: error instanceof Error ? error.message : String(error) });
  }
  const recurringContext = now() - startedAt > 60000 ? [] : await learnRecurringContext().catch(logged("recurring_context", [{ ok: false }]));
  const contactReconciliation = recurringContext.length || now() - startedAt > 90000 ? [] : await processContactReconciliation(1).catch(logged("contact_updates", []));
  const memoryContacts = recurringContext.length || now() - startedAt > 90000 ? [] : await processMemoryContactJobs(1).catch(logged("contact_suggestions", []));
  const memoryReconciliation = recurringContext.length || memoryContacts.length || now() - startedAt > 90000
    ? { deferred: true }
    : await processMemoryReconciliationJobs(1).catch(logged("memory_reconciliation", { error: "memory_reconciliation_unavailable" }));
  // Self-throttled per owner (six hours) and per person input, so most ticks cost one read.
  const affiliationDiscovery = recurringContext.length || memoryContacts.length || now() - startedAt > 90000
    ? []
    : await processAffiliationDiscovery().catch((error) => {
      console.error("[cron/manager-routines] affiliation discovery failed", { message: error instanceof Error ? error.message : String(error) });
      return [];
    });
  return { proactiveDrafts, proactive, proactiveActions, llmHealth, actionJobs, taskReconcile, memoryContacts, memoryReconciliation, contactReconciliation, recurringContext, affiliationDiscovery };
}

const length = (value: unknown) => (Array.isArray(value) ? value.length : 0);

/** One tick, counted by the pieces of work it claimed. */
export async function drainManagerRoutines(): Promise<{ processed: number }> {
  const result = await runManagerRoutines();
  const actions = (result.actionJobs as { processed?: number } | undefined)?.processed ?? 0;
  const reconciled = (result.taskReconcile as { claimed?: boolean } | undefined)?.claimed ? 1 : 0;
  return { processed: length(result.proactiveDrafts) + actions + reconciled + length(result.recurringContext) + length(result.contactReconciliation) + length(result.memoryContacts) + length(result.affiliationDiscovery) };
}
