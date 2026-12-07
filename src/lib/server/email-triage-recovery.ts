import { isValidAgentWorkflowOutput, parseAgentResponse, triageRejectionCode } from "../agent-policy";
import { canRunAiJob } from "./ai-capabilities";
import { automaticRevision } from "./automatic-inference";
import { callDirectModel, resolveDirectConnection } from "./direct-provider";
import { assertEmailAutomationCurrent, withEmailAutomation } from "./email-account-policy";
import { RECENT_TRIAGE_JOB_REASON } from "./email-recent-triage";
import { emailTriageJsonSchema } from "./email-triage-schema";
import { getLlmSnapshot } from "./llm-admin-store";
import { runWithLlmRouting } from "./llm-routing";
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
    await runWithLlmRouting({ workflow, userId: claim.owner_id, preferredModel: claim.model_id,
      timeoutMs: 30_000, maxInferenceAttempts: 1, safeToRetry: true, allowVerifiedRecoveryProbe: true,
      beforeInference: verify, usageContext: {taskId: claim.token},
      invoke: async ({connection, model}) => {
        const direct = await resolveDirectConnection(connection.runtime_ref, connection.applied_version, model.model_key);
        const response = await callDirectModel({connection: direct, model: model.model_key, capacityOwner: claim.owner_id,
          capacityPriority: "background", reasoningEffort: "low", signal, jsonSchema: emailTriageJsonSchema(),
          messages: [{role:"user", content:'Classify this synthetic email: "Please reply to confirm you received my report." Return the triage JSON envelope with no mutations.'}]});
        const truncated = ["length","max_tokens"].includes(response.stopReason ?? "");
        const validEnvelope = !truncated && isValidAgentWorkflowOutput(workflow, response.text);
        const result = parseAgentResponse(response.text);
        const valid = validEnvelope && !response.toolCalls.length && !result.proposedMutations.length &&
          result.emailTriage?.queue === "needs_reply" && result.emailTriage.action === "reply";
        return {value: true, valid, rejectionCode: valid ? undefined : response.toolCalls.length ? "unexpected_tool_call" :
          validEnvelope ? "invalid_triage_fields" : triageRejectionCode(response.text, truncated, false),
          responseId: response.id, inputTokens: response.usage?.prompt_tokens, outputTokens: response.usage?.completion_tokens,
          usageLedgerIds: response.usageId ? [response.usageId] : []};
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
