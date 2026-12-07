import { LlmCallFailure, type LlmFailureDiagnostic } from "./llm-routing";
import { classifyLlmFailure } from "@/lib/llm-admin";

type Stage = LlmFailureDiagnostic["stage"];
const causes = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ABORT_ERR"]);
export function diagnosedFailure(error: unknown, stage: Stage, beforeInference = false): LlmCallFailure {
  if (error instanceof LlmCallFailure) {
    error.diagnostic ??= { stage };
    return error;
  }
  const e = error as { name?: string; cause?: { code?: string }; code?: string } | null;
  const code = e?.cause?.code ?? e?.code;
  const failure = new LlmCallFailure(e?.name === "SyntaxError" && !beforeInference ? "invalid_output" : "unreachable", !beforeInference, beforeInference);
  failure.diagnostic = { stage, ...(code && causes.has(code) ? { causeCode: code } : {}),
    ...(["AbortError", "TimeoutError", "SyntaxError", "TypeError"].includes(e?.name ?? "") ? { errorKind: e!.name } : {}) };
  return failure;
}
export function httpFailure(response: Response, stage: Stage): LlmCallFailure {
  const code = response.status >= 400 && response.status < 500 && ![401, 402, 403, 429].includes(response.status)
    ? "invalid_output" : classifyLlmFailure(response.status);
  const before = stage === "connection_resolution" || response.status < 500;
  const failure = new LlmCallFailure(code, !before, before);
  const id = response.headers.get("x-request-id") ?? response.headers.get("request-id");
  failure.diagnostic = { stage, httpStatus: response.status,
    ...(id && /^[A-Za-z0-9_-]{1,100}$/.test(id) && !/secret|token|bearer|api.?key/i.test(id) ? { requestId: id } : {}) };
  return failure;
}
/** Never retain raw exception messages, response bodies, headers, endpoints or credentials. */
export async function diagnosticFetch(fetcher: typeof fetch, url: string, init: RequestInit, stage: Stage = "provider_http") {
  try { return await fetcher(url, init); }
  catch (error) { throw diagnosedFailure(error, stage, stage === "connection_resolution"); }
}
