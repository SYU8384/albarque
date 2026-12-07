import { readUpdatesAssessmentOutput } from "@/lib/updates-assessment-output";
import { buildAgentInput } from "./agent-runtime-prompt";
import { recoverReadOnlyEmailOutput } from "./email-output-recovery";
import { automaticInferenceContext } from "./server/automatic-inference";
import { isValidAgentWorkflowOutput, parseAgentResponse } from "./agent-policy";
import { estimateRuntimeUsage } from "./agent-usage-estimation";
import {
  openClawGatewayFailure,
  postOpenClawChatCompletion,
  type OpenClawGatewaySelection,
} from "./openclaw-gateway";
import type {
  AgentRequestPayload,
  AgentResponsePayload,
  AgentRuntimeContext,
} from "./types";

const agentRuntimeErrorReply =
  "The agent could not respond. Check runtime configuration and try again.";
const sensitiveRuntimeTextPattern =
  /(api[_-]?key|secret|password|passwd|private[_-]?key|service[_-]?role|access[_-]?token|refresh[_-]?token|authorization:\s*bearer|index\.sqlite|\/home\/|[A-Z]:\\|ENOTDIR|EACCES|ENOENT)/i;

export type AgentRuntime = {
  id: "openclaw" | "native";
  run(
    payload: AgentRequestPayload,
    context?: AgentRuntimeContext,
  ): Promise<AgentResponsePayload>;
};

export type RuntimeEnv = {
  ALBARQUE_AGENT_RUNTIME?: string;
  ALBARQUE_DIRECT_CONNECTIONS?: string;
  ALBARQUE_RUNTIME_URL?: string;
  ALBARQUE_RUNTIME_TOKEN?: string;
  ALBARQUE_MODEL?: string;
  OPENCLAW_GATEWAY_URL?: string;
  OPENCLAW_GATEWAY_TOKEN?: string;
  OPENCLAW_AGENT_ID?: string;
  OPENCLAW_HTTP_PATH?: string;
  OPENCLAW_LCM_PATH?: string;
  OPENCLAW_DOCTOR_PATH?: string;
};

export function selectAgentRuntime(
  env: RuntimeEnv = process.env as RuntimeEnv,
): AgentRuntime {
  const backend = env.ALBARQUE_AGENT_RUNTIME?.trim() || "native";
  if (backend === "native") return { id: "native", async run(payload, context) {
    const {createNativeAgentRuntime} = await import("./server/native-agent-runtime");
    return createNativeAgentRuntime().run(payload, context);
  }};
  if (backend !== "openclaw") throw new Error("AGENT_RUNTIME_CONFIGURATION_INVALID");
  return createOpenClawRuntime(env);
}

function createOpenClawRuntime(
  env: RuntimeEnv = process.env as RuntimeEnv,
): AgentRuntime {
  return {
    id: "openclaw",
    async run(payload, context) {
      if (context?.userId) {
        const { requireAiAccess } = await import("./server/ai-capabilities");
        await requireAiAccess(context.userId);
      }
      if (!env.OPENCLAW_GATEWAY_URL) {
        return openClawSetupResponse("OPENCLAW_GATEWAY_URL missing");
      }
      if (context?.userId && !context.openClawAgentId?.trim()) {
        return openClawUserBindingMissingResponse();
      }

      try {
        const agentId = resolveOpenClawAgentId(env, context);
        const sessionKey = resolveOpenClawSessionKeyForTest(payload, context);
        const openClawInput = context?.backgroundPrompt ?? buildOpenClawInput(payload);
        if ((context?.backgroundPrompt || payload.mode === "process_email_event") && new TextEncoder().encode(openClawInput).byteLength > 32768) throw new Error("EMAIL_WORK_CONTEXT_TOO_LARGE");
        const timeoutMs = Math.max(1, Math.min(context?.timeoutMs ?? 300000, 870000));
        const signal = composeRuntimeAbortSignal(context?.abortSignal, timeoutMs);
        const { callModel, readOpenAiUsage } = await import("./server/model-call");
        const { runtimeUsage } = await import("./server/model-usage");
        // The gateway runs its own agent loop and calls the model itself; routing,
        // the lease and accounting still go through the model call module.
        const routed=await callModel({workflow:payload.mode,automaticInference:automaticInferenceContext(payload,context),userId:context?.userId,preferredModel:context?.model,preserveAssignment:context?.preserveModelAssignment,timeoutMs,maxInferenceAttempts:context?.maxInferenceAttempts,safeToRetry:context?.disableTools===true,allowVerifiedRecoveryProbe:context?.disableTools===true&&context?.allowVerifiedRecoveryProbe===true,beforeInference:context?.beforeInference,usageContext:context?.usageContext,capabilities:context?.disableTools?["json"]:undefined,converse:async({selection,record})=>{
        const gateway = await postOpenClawChatCompletion(env, {
          selection,
          // The pinned gateway uses explicit keys verbatim. Include the bound agent
          // so agentCommand cannot interpret a raw user key under the default agent.
          sessionKey: `agent:${agentId}:${["propose_workspace_updates_from_email", "triage_email_event", "process_email_event"].includes(payload.mode) ? resolveOpenClawSessionKeyForTest(payload, context) : sessionKey}`,
          locale: payload.locale,
          idempotencyKey: context?.idempotencyKey,
          signal,
          body: JSON.stringify({
            model: `openclaw/${agentId}`,
            messages: [
              {
                role: "user",
                content: openClawInput,
              },
            ],
            temperature: 0.3,
            response_format: { type: "json_object" },
            ...(context?.disableTools ? { tools: [] } : {}),
          }),
        });

        if (!gateway.ok) {
          const failure=openClawGatewayFailure(gateway,context?.disableTools!==true);
          if(context?.usageContext?.purpose==="email_draft_quality") console.warn("[email-draft-gateway-failure]", {status:gateway.status,failure:failure.code,beforeInference:gateway.beforeInference});
          throw failure;
        }

        const data = (await gateway.response.json()) as OpenClawChatCompletionResponse;
        const responseContent = data.choices?.[0]?.message?.content ?? "";
        const assessment = context?.updatesAssessment && context.disableTools && context.validateResponse && data.choices?.[0]?.finish_reason !== "length" && !data.choices?.[0]?.message?.tool_calls?.length ? readUpdatesAssessmentOutput(responseContent) : undefined;
        const strictWorkflow = Boolean(assessment) || isValidAgentWorkflowOutput(payload.mode, responseContent);
        const recovered = !strictWorkflow && payload.mode === "chat" ? recoverReadOnlyEmailOutput(responseContent, payload.locale) : undefined;
        const parsed = assessment ?? recovered ?? parseAgentResponse(responseContent);
        if (recovered) console.info("[email-draft-format]", {recovered:true,bytes:new TextEncoder().encode(responseContent).byteLength});
        const reported = readOpenAiUsage(data.usage);
        record(reported);
        const usage = runtimeUsage(reported);
        const value=withRuntimeMetadata(parsed, {
          usage,
          usageEstimate: usage
            ? undefined
            : estimateRuntimeUsage(openClawInput, responseContent),
          requestId: extractRuntimeRequestId(data, gateway.response.headers),
          responseId: extractRuntimeResponseId(data, gateway.response.headers),
        });
        const validWorkflow = strictWorkflow || Boolean(recovered);
        const validAssessment = context?.validateResponse?.(value) ?? true;
        const valid = validWorkflow && validAssessment;
        return {value,valid,validationFailure: validWorkflow && !validAssessment ? "assessment_validation_failed" as const : undefined,requestId:value.runtimeMetadata?.requestId,responseId:value.runtimeMetadata?.responseId,promptBytes:new TextEncoder().encode(openClawInput).byteLength};
        }});
        return {...routed.value,runtimeMetadata:{...routed.value.runtimeMetadata,...(routed.reused?{reused:true}:{}),connectionId:routed.selection.connection.id,modelId:routed.selection.model.id,model:routed.selection.modelRef,routeVersion:routed.selection.routeVersion}};
      } catch (error) {
        return {
          reply: agentRuntimeErrorReply,
          citations: [],
          proposedMutations: [],
          error: error instanceof Error ? error.message : String(error),
          ...((error as {lastValue?: AgentResponsePayload})?.lastValue?.runtimeMetadata ? {runtimeMetadata:(error as {lastValue: AgentResponsePayload}).lastValue.runtimeMetadata} : {}),
        };
      }
    },
  };
}

export function buildOpenClawInput(payload: AgentRequestPayload) { return buildAgentInput(payload, "openclaw"); }

function withRuntimeMetadata(
  response: AgentResponsePayload,
  metadata: {
    usage?: NonNullable<AgentResponsePayload["runtimeMetadata"]>["usage"];
    usageEstimate?: NonNullable<
      AgentResponsePayload["runtimeMetadata"]
    >["usageEstimate"];
    requestId?: string;
    responseId?: string;
  },
): AgentResponsePayload {
  return {
    ...response,
    runtimeMetadata: {
      ...response.runtimeMetadata,
      ...(metadata.usage ? { usage: metadata.usage } : {}),
      ...(metadata.usageEstimate
        ? { usageEstimate: metadata.usageEstimate }
        : {}),
      ...(metadata.requestId ? { requestId: metadata.requestId } : {}),
      ...(metadata.responseId ? { responseId: metadata.responseId } : {}),
    },
  };
}

function normalizeString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function extractRuntimeRequestId(
  data: OpenClawChatCompletionResponse,
  headers?: Pick<Headers, "get">,
) {
  return (
    safeRuntimeIdentifier(data.request_id) ??
    safeRuntimeIdentifier(data.requestId) ??
    safeRuntimeIdentifier(headerValue(headers, "x-openclaw-request-id")) ??
    safeRuntimeIdentifier(headerValue(headers, "x-request-id")) ??
    safeRuntimeIdentifier(headerValue(headers, "openai-request-id")) ??
    safeRuntimeIdentifier(headerValue(headers, "x-provider-request-id"))
  );
}

function extractRuntimeResponseId(
  data: OpenClawChatCompletionResponse,
  headers?: Pick<Headers, "get">,
) {
  return (
    safeRuntimeIdentifier(data.id) ??
    safeRuntimeIdentifier(data.response_id) ??
    safeRuntimeIdentifier(data.responseId) ??
    safeRuntimeIdentifier(headerValue(headers, "x-openclaw-response-id")) ??
    safeRuntimeIdentifier(headerValue(headers, "x-response-id")) ??
    safeRuntimeIdentifier(headerValue(headers, "x-provider-response-id"))
  );
}

function headerValue(headers: Pick<Headers, "get"> | undefined, name: string) {
  return headers && typeof headers.get === "function"
    ? headers.get(name)
    : null;
}

function safeRuntimeIdentifier(value: unknown) {
  const trimmed = normalizeString(value).slice(0, 160);
  if (!trimmed || sensitiveRuntimeTextPattern.test(trimmed)) return undefined;
  return /^[A-Za-z0-9._:-]+$/.test(trimmed) ? trimmed : undefined;
}

function resolveOpenClawAgentId(
  env: RuntimeEnv,
  context?: AgentRuntimeContext,
) {
  const contextAgentId = context?.openClawAgentId?.trim();
  if (contextAgentId) {
    return contextAgentId;
  }

  return env.OPENCLAW_AGENT_ID ?? "albarque-main";
}

function composeRuntimeAbortSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number | undefined
): AbortSignal | undefined {
  if (!parentSignal && !timeoutMs) return undefined;
  if (parentSignal && !timeoutMs) return parentSignal;
  const controller = new AbortController();
  const forward = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) return parentSignal;
    parentSignal.addEventListener("abort", forward, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs) {
    timer = setTimeout(forward, timeoutMs);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
  }
  controller.signal.addEventListener("abort", () => {
    if (timer) clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener("abort", forward);
  }, { once: true });
  return controller.signal;
}

export function resolveOpenClawSessionKeyForTest(
  payload: AgentRequestPayload,
  context?: AgentRuntimeContext,
) {
  const userKey = context?.userId ? `user:${context.userId}` : "user:unknown";
  if (payload.mode === "chat") {
    return payload.conversationId ? `${userKey}:chat:${payload.conversationId}` : `${userKey}:chat`;
  }
  if (["propose_workspace_updates_from_email", "triage_email_event", "process_email_event"].includes(payload.mode)) {
    return `${userKey}:background:${crypto.randomUUID()}`;
  }
  const sessionKey =
    payload.activeSessionId ??
    payload.inboundEmailEvent?.messageId ??
    payload.mode;
  return `${userKey}:session:${sessionKey}`;
}

type OpenClawChatCompletionResponse = {
  id?: unknown;
  request_id?: unknown;
  requestId?: unknown;
  response_id?: unknown;
  responseId?: unknown;
  choices?: Array<{
    finish_reason?: string;
    message?: {
      tool_calls?: unknown[];
      content?: string;
    };
  }>;
  usage?: unknown;
};

function openClawSetupResponse(error: string): AgentResponsePayload {
  return {
    reply:
      "The agent runtime is required but not ready. Configure the runtime gateway, then restart the dev server.",
    citations: [],
    proposedMutations: [],
    setupRequired: true,
    error,
  };
}

function openClawUserBindingMissingResponse(): AgentResponsePayload {
  return {
    reply: agentRuntimeErrorReply,
    citations: [],
    proposedMutations: [],
    error: "OpenClaw user binding missing",
  };
}
