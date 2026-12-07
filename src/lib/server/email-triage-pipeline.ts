import { processEmailTriageRuleJobs } from "./email-triage";
import { processEmailTriageRulePreviewItems } from "./email-triage-rules";
import { processConfiguredEmailTriageWorkers } from "./email-triage-worker-pools";
import { advancePendingCategoryInterpretations } from "./email-category-interpretation-lifecycle";
import { syncPendingGmailInbound } from "./gmail-inbound";

/**
 * The scheduled email pipeline: triage workers, pending category
 * interpretation lifecycle, rule jobs, rule preview jobs, and Gmail inbound
 * sync run as one tick. Pipeline membership lives here so cron routes stay
 * thin envelopes.
 */
export async function runEmailTriagePipeline(limit: number) {
  const [triageResults, lifecycleResults, ruleResults, previewResults, gmailResults] = await Promise.all([
    processConfiguredEmailTriageWorkers(),
    advancePendingCategoryInterpretations(limit),
    processEmailTriageRuleJobs(limit),
    processEmailTriageRulePreviewItems(limit),
    syncPendingGmailInbound({ maxMessages: limit })
  ]);
  const { compileResults, previewResults: policyResults, stalledResults } = lifecycleResults;
  return { triageResults, compileResults, policyResults, stalledResults, ruleResults, previewResults, gmailResults };
}

/** Gmail-only tick used for high-frequency inbound sync. */
export async function runGmailInboundPipeline(maxBatchSize: number) {
  return syncPendingGmailInbound({ maxMessages: Math.max(1, maxBatchSize) });
}
