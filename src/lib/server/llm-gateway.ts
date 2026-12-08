import { agentBackend } from "@/lib/agent-backend";
const LLM_GATEWAY_ERROR_CODES = [
  "authentication_failed",
  "insufficient_balance",
  "rate_limited",
  "unreachable",
  "invalid_output",
] as const;
export type LlmGatewayErrorCode = (typeof LLM_GATEWAY_ERROR_CODES)[number];

export function llmGatewayErrorCode(value: unknown): LlmGatewayErrorCode | undefined {
  return typeof value === "string" && (LLM_GATEWAY_ERROR_CODES as readonly string[]).includes(value)
    ? value as LlmGatewayErrorCode
    : undefined;
}

export class LlmGatewayError extends Error {
  constructor(
    message: string,
    public uncertain = false,
    public code?: LlmGatewayErrorCode,
  ) {
    super(message);
  }
}
/** Server-only administration transport. Never returns raw gateway errors. */
export async function llmGateway<T>(action: string, input?: Record<string, unknown>): Promise<T> {
  const legacy=agentBackend()==="openclaw";
  const base = (legacy?process.env.OPENCLAW_GATEWAY_URL:process.env.ALBARQUE_RUNTIME_URL)?.trim().replace(/\/+$/, "");
  const token = (legacy?process.env.OPENCLAW_GATEWAY_TOKEN:process.env.ALBARQUE_RUNTIME_TOKEN)?.trim();
  if (!base || !token) throw new Error("Model administration is not configured.");
  const url = new URL(base);
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    throw new Error("Model credential transport requires HTTPS.");
  let response: Response;
  try {
    response = await fetch(base + "/api/v1/admin/model-connections/" + action, {
      method: input ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        ...(input ? { "Content-Type": "application/json" } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
      signal: AbortSignal.timeout(action === "test" ? 90_000 : 15_000),
      cache: "no-store",
    });
  } catch {
    throw new LlmGatewayError("Model did not confirm this operation.", true);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!body || typeof body !== "object")
    throw new LlmGatewayError("Model did not return a complete operation result.", true);
  const payload = body as { ok?: unknown; result?: unknown; error?: unknown; errorCode?: unknown };
  const code = llmGatewayErrorCode(payload.errorCode ?? payload.error);
  if (!response.ok)
    throw new LlmGatewayError(
      response.status === 404
        ? "Model LLM administration capability needs installation."
        : response.status === 401 || response.status === 403
          ? "Model administration authentication failed."
          : "Model administration request failed.",
      response.status >= 500,
      code,
    );
  if (payload.ok !== true)
    throw new LlmGatewayError("Model administration did not confirm the operation.", !code, code);
  if (!("result" in payload) || payload.result === undefined || payload.result === null)
    throw new LlmGatewayError("Model did not return a complete operation result.", true);
  return payload.result as T;
}
export type GatewayLlmInventory = {
  defaultModel?: string;
  providers: Array<{
    id: string;
    name: string;
    authMethods?: Array<{ id: string; label: string; hint?: string }>;
    models: Array<{ id: string; name: string; capabilities: string[] }>;
  }>;
  connections: Array<{
    id: string;
    name: string;
    provider: string;
    accountScope: string;
    runtimeRef: string;
    version: number;
    operationId?: string;
    authMethodId?: string;
    endpoint?: string;
    ready: boolean;
    modelIds: string[];
  }>;
};
