import { personalProfileContext } from "../personal-profile";
import { selectAgentRuntime, type AgentRuntime } from "../agent-runtime";
import type {
  AgentRequestPayload,
  AgentResponsePayload,
  AgentRuntimeContext,
} from "../types";
import {
  ensureOpenClawUserBinding,
  type OpenClawUserBinding,
} from "./openclaw-bindings";
import { getWorkspaceForUser } from "./workspace-store";
import { requireAiAccess } from "./ai-capabilities";
import { assertEmailAutomationCurrent } from "./email-account-policy";
import { guardGeneratedEmailDrafts, emailRepairPrompt } from "./email-draft-quality";
import { recordAgentUsageEvent } from "./agent-usage";
import { automaticInferenceContext } from "./automatic-inference";
import { resolveBootstrapLocale } from "./locale-resolution";
import { isAppLocale } from "../preferences";
import { generationLanguageInstruction } from "../generation-language";
import { createSupabaseAdmin } from "./supabase-admin";


type ResolvedWorkspace = Awaited<ReturnType<typeof getWorkspaceForUser>>;

/** Per-run context flags. Identity fields are owned by the invocation seam. */
export type AgentInvocationRunOptions = Omit<
  AgentRuntimeContext,
  "userId" | "openClawAgentId" | "openClawWorkspaceSlug"
>;

/** Pre-resolved pieces for callers that hoist resolution or inject doubles. */
export type AgentInvocationResolutionOptions = {
  runtime?: AgentRuntime;
  binding?: OpenClawUserBinding;
  workspace?: ResolvedWorkspace;
};

export type AgentInvocation = {
  runtime: AgentRuntime;
  workspace: ResolvedWorkspace;
  binding: OpenClawUserBinding | null;
  run(
    payload: Omit<AgentRequestPayload, "workspaceSnapshot"> & {
      /** Preassembled snapshot wins over the resolved workspace (e.g. chat redacts secrets). */
      workspaceSnapshot?: AgentRequestPayload["workspaceSnapshot"];
    },
    options?: AgentInvocationRunOptions,
  ): Promise<AgentResponsePayload>;
};

/**
 * Resolves the full agent invocation recipe for a user: workspace snapshot,
 * OpenClaw user binding, and runtime selection. Server-only — gateway
 * credentials and binding data must never reach browser clients.
 */
export async function resolveAgentInvocation(
  userId: string,
  options: AgentInvocationResolutionOptions = {},
): Promise<AgentInvocation> {
  await requireAiAccess(userId);
  const runtime = options.runtime ?? selectAgentRuntime();
  const [workspace, binding] = await Promise.all([
    options.workspace
      ? Promise.resolve(options.workspace)
      : getWorkspaceForUser(userId),
    options.binding
      ? Promise.resolve(options.binding)
      : runtime.id === "openclaw" ? ensureOpenClawUserBinding(userId) : Promise.resolve(null),
  ]);
  const identity: Pick<
    AgentRuntimeContext,
    "userId" | "openClawAgentId" | "openClawWorkspaceSlug"
  > = {
    userId,
    openClawAgentId: binding?.agentId,
    openClawWorkspaceSlug: binding?.workspaceSlug,
  };
  return {
    runtime,
    workspace,
    binding,
    run: async (payload, runOptions = {}) => {
      await assertEmailAutomationCurrent();
      // Resolve once for this generation; saved messages and summaries are never rewritten.
      let browserLocale: string | undefined;
      if (!payload.locale && !isAppLocale(workspace.localePreference)) {
        // Background work has no browser headers. Updates retains the last
        // effective browser locale for Auto, scoped to this owner.
        const { data, error } = await createSupabaseAdmin().from("manager_proactive_settings")
          .select("locale").eq("user_id", userId).maybeSingle();
        if (error) throw new Error("Could not resolve the workspace output language.");
        browserLocale = data?.locale;
      }
      payload = { ...payload, locale: resolveBootstrapLocale(workspace, browserLocale, payload.locale) };
      if (runOptions.backgroundPrompt && !runOptions.updatesAssessment) {
        runOptions = { ...runOptions, backgroundPrompt: generationLanguageInstruction(payload.locale) + "\n\n" + runOptions.backgroundPrompt };
      }
      // Contextual Project/Relationship chats use a custom prompt instead of the normal chat policy.
      if (runOptions.personRecall && runOptions.backgroundPrompt) {
        runOptions = { ...runOptions, backgroundPrompt: runOptions.backgroundPrompt + "\n" + personalProfileContext(workspace.bootstrapAnswers, workspace.chatMessages) };
      }
      const started = Date.now();
      const result = await runtime.run(
        { ...payload, workspaceSnapshot: payload.workspaceSnapshot ?? workspace },
        { ...runOptions, ...identity },
      );
      await assertEmailAutomationCurrent();
      const guarded = await guardGeneratedEmailDrafts(result, payload, async (drafts, timeoutMs, sources, attempt) => {
        await assertEmailAutomationCurrent();
        const automatic = automaticInferenceContext({ ...payload, workspaceSnapshot: payload.workspaceSnapshot ?? workspace }, runOptions);
        const repaired = await runtime.run(
          { mode: "chat", conversationId: `email-quality:${crypto.randomUUID()}`, userMessage: "Audit email draft text against the supplied source facts only.", locale: payload.locale, workspaceSnapshot: payload.workspaceSnapshot ?? workspace },
          { ...identity, backgroundPrompt: emailRepairPrompt(drafts, sources, attempt), disableTools: true, maxInferenceAttempts: 1, timeoutMs,
            abortSignal: runOptions.abortSignal, beforeInference: runOptions.beforeInference,
            model: runOptions.model, preserveModelAssignment: runOptions.preserveModelAssignment,
            automaticInference: automatic ? { source: `${automatic.source}:email-quality`, key: `${automatic.key}:v4:${attempt}` } : false,
            usageContext: { ...runOptions.usageContext, clientTurnId: payload.clientTurnId, purpose: "email_draft_quality", reviewAttempt: String(attempt) },
          },
        );
        await assertEmailAutomationCurrent();
        await recordAgentUsageEvent({userId,mode:"chat",source:"email_draft",contextIds:{clientTurnId:payload.clientTurnId,runId:runOptions.usageContext?.runId},response:repaired,success:!repaired.error});
        return repaired;
      }, (runOptions.timeoutMs ?? 300000) - (Date.now() - started));
      await assertEmailAutomationCurrent();
      return guarded;
    },
  };
}

/**
 * Deep entry point for the standard "invoke the agent for this user"
 * workflow: resolves workspace, binding, and runtime, assembles the runtime
 * context, and runs the payload.
 */
export async function runAgentWorkflow(
  userId: string,
  payload: Omit<AgentRequestPayload, "workspaceSnapshot">,
  options: AgentInvocationRunOptions & AgentInvocationResolutionOptions = {},
): Promise<AgentResponsePayload> {
  const { runtime, binding, workspace, ...runOptions } = options;
  const invocation = await resolveAgentInvocation(userId, {
    runtime,
    binding,
    workspace,
  });
  return invocation.run(payload, runOptions);
}
