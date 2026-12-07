import { formatTaskHeader, sanitizeOpaqueTaskId } from "@/lib/task-spend";
import {callDirectModel,resolveDirectConnection} from "./direct-provider";
import { classifyLlmFailure } from "@/lib/llm-admin";
import { postOpenClawChatCompletion } from "@/lib/openclaw-gateway";
import type { RuntimeEnv } from "@/lib/agent-runtime";

export type ProductFeedbackAnalysisRuntimeInput = {
  prompt: string;
  /** Server-created, short-lived private object URLs. Never expose these to the browser. */
  imageUrls: string[];
  idempotencyKey: string;
  validate?: (value: Record<string, unknown>) => unknown;
};

class ProductFeedbackAnalysisRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProductFeedbackAnalysisRuntimeError";
  }
}

type OpenClawChatCompletionResponse = {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
};

/** Runs administrator-only product feedback analysis through the OpenClaw gateway. */
export async function runProductFeedbackAnalysis(
  input: ProductFeedbackAnalysisRuntimeInput,
  env: RuntimeEnv = process.env as RuntimeEnv,
) {
  if (!env.OPENCLAW_GATEWAY_URL && !env.ALBARQUE_RUNTIME_URL && !env.ALBARQUE_DIRECT_CONNECTIONS) {
    throw new ProductFeedbackAnalysisRuntimeError("AI analysis is not configured. Set up the OpenClaw gateway and try again.");
  }
  const prompt = input.prompt.trim();
  if (!prompt) throw new ProductFeedbackAnalysisRuntimeError("AI analysis needs feedback to analyze.");

  const imageUrls = input.imageUrls.filter((value) => /^https?:\/\//i.test(value)).slice(0, 60);
  const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
  imageUrls.forEach((url) => content.push({ type: "image_url", image_url: { url } }));

  try {
    const feedbackTaskId = sanitizeOpaqueTaskId(input.idempotencyKey) ?? crypto.randomUUID();
    const taskHeader = formatTaskHeader({ taskKind: "feedback_analysis", taskId: feedbackTaskId });
    const {runWithLlmRouting,LlmCallFailure}=await import("./llm-routing");
    const routed=await runWithLlmRouting({workflow:"product_feedback_analysis",safeToRetry:true,usageContext:{purpose:"feedback_analysis",runId:feedbackTaskId},taskAttribution:{taskKind:"feedback_analysis",taskId:feedbackTaskId},capabilities:imageUrls.length?["json","image"]:["json"],invoke:async(selection)=>{
    if(!env.ALBARQUE_AGENT_RUNTIME||env.ALBARQUE_AGENT_RUNTIME==="native"){
      const connection=await resolveDirectConnection(selection.connection.runtime_ref,selection.connection.applied_version,selection.model.model_key,env);
      const response=await callDirectModel({connection,model:selection.model.model_key,...(taskHeader?{taskHeader}:{}),reasoningEffort:"high",messages:[{role:"user",content}],signal:AbortSignal.timeout(240000)});
      const parsed=parseProductFeedbackRuntimeJson(response.text);
      if(!parsed)throw new LlmCallFailure("invalid_output");
      try{input.validate?.(parsed);}catch{throw new LlmCallFailure("invalid_output");}
      return {value:parsed,valid:true,...(response.usageId?{usageLedgerIds:[response.usageId]}:{}),inputTokens:response.usage?.prompt_tokens,outputTokens:response.usage?.completion_tokens};
    }
    const gateway = await postOpenClawChatCompletion(env, {
      selection,
      sessionKey: `admin:product-feedback:${input.idempotencyKey.slice(0, 120)}`,
      idempotencyKey: input.idempotencyKey.slice(0, 160),
      signal: AbortSignal.timeout(300000),
      body: JSON.stringify({
        model: `openclaw/${env.OPENCLAW_AGENT_ID ?? "albarque-main"}`,
        messages: [{ role: "user", content }],
        temperature: 0.2,
        response_format: { type: "json_object" },
        tools: [],
      }),
    });
    if(!gateway.ok){const failure=classifyLlmFailure(gateway.status,gateway.code);throw new LlmCallFailure(failure,failure==="unreachable"&&gateway.status>=500);}
    const payload = (await gateway.response.json()) as OpenClawChatCompletionResponse;
    const contentText = payload.choices?.[0]?.message?.content;
    const parsed = parseProductFeedbackRuntimeJson(contentText);
    if (!parsed) throw new LlmCallFailure("invalid_output");
    try { input.validate?.(parsed); } catch { throw new LlmCallFailure("invalid_output"); }
    return {value:parsed,valid:true};
    }});
    return {...routed.value, runtimeMetadata: {model: routed.selection.modelRef, connectionId: routed.selection.connection.id, modelId: routed.selection.model.id, routeVersion: routed.selection.routeVersion}};
  } catch (error) {
    if (error instanceof ProductFeedbackAnalysisRuntimeError) throw error;
    throw new ProductFeedbackAnalysisRuntimeError("AI analysis is temporarily unavailable. Try again.");
  }
}

function parseProductFeedbackRuntimeJson(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const candidates = [trimmed, trimmed.match(/^```(?:json)?\s*([\s\S]+?)\s*```$/)?.[1]];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {}
  }
  return undefined;
}
