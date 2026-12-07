import { isValidAgentWorkflowOutput, parseAgentResponse, triageRejectionCode } from "../agent-policy";
import { canRunAiJob } from "./ai-capabilities";
import { automaticRevision } from "./automatic-inference";
import { assertEmailAutomationCurrent, withEmailAutomation } from "./email-account-policy";
import { RECENT_TRIAGE_JOB_REASON } from "./email-recent-triage";
import { emailTriageJsonSchema } from "./email-triage-schema";
import { getLlmSnapshot } from "./llm-admin-store";
import { callModel } from "./model-call";
import { createSupabaseAdmin } from "./supabase-admin";

const workflow = "triage_email_event";

export async function probeDueTriageRoute() {
  if (process.env.ALBARQUE_AGENT_RUNTIME && process.env.ALBARQUE_AGENT_RUNTIME !== "native") return;
  const db = createSupabaseAdmin();
  const { data, error } = await db.rpc("om_claim_triage_probe");
  if (error) throw new Error("TRIAGE_PROBE_CLAIM_FAILED");
  const claim = data?.[0];
  if (!claim) return;
  await withEmailAutomation(claim.owner_id, claim.message_id, claim.created_at, db, async () => {
    const verify = async () => {
      await assertEmailAutomationCurrent();
      const snapshot = await getLlmSnapshot(true);
      const model = snapshot.models.find(candidate => candidate.id === claim.model_id);
      const connection = snapshot.connections.find(candidate => candidate.id === model?.connection_id);
      if (!connection || connection.credential_ready === false || connection.desired_version !== connection.applied_version ||
          !await canRunAiJob(claim.owner_id, claim.created_at, db) || automaticRevision(snapshot, workflow) !== claim.revision) {
        throw new Error("TRIAGE_PROBE_INELIGIBLE");
      }
    };
    const signal = AbortSignal.timeout(30_000);
    await callModel({ workflow, userId: claim.owner_id, preferredModel: claim.model_id,
      timeoutMs: 30_000, maxInferenceAttempts: 1, safeToRetry: true, allowVerifiedRecoveryProbe: true,
      beforeInference: verify, usageContext: {taskId: claim.token},
      priority: "background", effort: "low", signal, output: emailTriageJsonSchema(),
      messages: [{role:"user", content:'Classify this synthetic email: "Please reply to confirm you received my report." Return the triage JSON envelope with no mutations.'}],
      read: reply => {
        const truncated = reply.stopReason !== "end" && reply.stopReason !== "tool_use";
        const validEnvelope = !truncated && isValidAgentWorkflowOutput(workflow, reply.text);
        const result = parseAgentResponse(reply.text);
        const valid = validEnvelope && !reply.toolCalls.length && !result.proposedMutations.length &&
          result.emailTriage?.queue === "needs_reply" && result.emailTriage.action === "reply";
        return {value: true, valid, rejectionCode: valid ? undefined : reply.toolCalls.length ? "unexpected_tool_call" :
          validEnvelope ? "invalid_triage_fields" : triageRejectionCode(reply.text, truncated, false)};
      }});
    await verify();
    // A stale worker can become ineligible before the workflow reaches the pause threshold.
    // Successful routing refreshes its connection health, so it can claim work normally.
    if (!claim.pause_stamp) return;
    const trial = await db.rpc("om_allow_triage_trial", {p_user: claim.owner_id, p_revision: claim.revision,
      p_pause: claim.pause_stamp, p_token: claim.token});
    if (trial.error) throw new Error("TRIAGE_PROBE_SETTLEMENT_FAILED");
  }, {recentTriage: claim.reason === RECENT_TRIAGE_JOB_REASON});
}
