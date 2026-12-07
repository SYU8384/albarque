import { modelReadiness } from "./ai-capabilities";
import { agentBackend } from "@/lib/agent-backend";
import { sanitizeOpaqueTaskId } from "@/lib/task-spend";
import { openClawGatewayFailure, postOpenClawChatCompletion } from "@/lib/openclaw-gateway";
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

const FEEDBACK_NOT_READY = {
  not_connected: "AI analysis is not configured. Connect a model for product feedback analysis and try again.",
  key_rejected: "The AI provider rejected its key. Check the connection and try again.",
  cooling_down: "The AI provider asked us to wait. Try again shortly.",
};

/** Runs administrator-only product feedback analysis on the routed model. */
export async function runProductFeedbackAnalysis(
  input: ProductFeedbackAnalysisRuntimeInput,
  env: RuntimeEnv = process.env as RuntimeEnv,
) {
  const readiness = await modelReadiness("product_feedback_analysis", env);
  if (readiness !== "ready") throw new ProductFeedbackAnalysisRuntimeError(FEEDBACK_NOT_READY[readiness]);
  const prompt = input.prompt.trim();
  if (!prompt) throw new ProductFeedbackAnalysisRuntimeError("AI analysis needs feedback to analyze.");

  const imageUrls = input.imageUrls.filter((value) => /^https?:\/\//i.test(value)).slice(0, 60);
  const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
  imageUrls.forEach((url) => content.push({ type: "image_url", image_url: { url } }));

  try {
    const feedbackTaskId = sanitizeOpaqueTaskId(input.idempotencyKey) ?? crypto.randomUUID();
    const {callModel,LlmCallFailure,readOpenAiUsage}=await import("./model-call");
    const judge=(text:unknown)=>{
      const parsed=parseProductFeedbackRuntimeJson(text);
      if(!parsed)throw new LlmCallFailure("invalid_output");
      try{input.validate?.(parsed);}catch{throw new LlmCallFailure("invalid_output");}
      return {value:parsed,valid:true};
    };
    const routing={workflow:"product_feedback_analysis" as const,safeToRetry:true,usageContext:{purpose:"feedback_analysis",runId:feedbackTaskId},taskAttribution:{taskKind:"feedback_analysis" as const,taskId:feedbackTaskId},capabilities:imageUrls.length?["json","image"]:["json"]};
    const routed=agentBackend(env)==="native"
      ? await callModel({...routing,effort:"high",signal:AbortSignal.timeout(240000),messages:[{role:"user",content}],read:reply=>judge(reply.text)})
      : await callModel({...routing,converse:async({selection,record})=>{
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
    if(!gateway.ok)throw openClawGatewayFailure(gateway,false);
    const payload = (await gateway.response.json()) as OpenClawChatCompletionResponse & {usage?:unknown};
    record(readOpenAiUsage(payload.usage));
    return judge(payload.choices?.[0]?.message?.content);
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
