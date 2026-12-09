import type { TriageRejectionCode } from "@/lib/agent-policy";
import type { CallUsage } from "../model-usage";

export type LlmFailureCode = "capacity_request_too_large" | "capacity_wait" | "insufficient_balance" | "authentication_failed" | "rate_limited" | "unreachable" | "invalid_output" | "assessment_validation_failed";
export type LlmFailureDiagnostic = { stage: "connection_resolution" | "provider_http" | "provider_stream" | "provider_response" | "runtime"; rejectionCode?: TriageRejectionCode; httpStatus?: number; requestId?: string; causeCode?: string; errorKind?: string };

/**
 * A failed model call. `uncertain`: the provider may still be running it, so it
 * must not be replayed unless the work is safe to repeat. `beforeInference`:
 * the provider refused it before any model ran.
 */
export class LlmCallFailure extends Error {
  diagnostic?: LlmFailureDiagnostic;
  activityUsage?: CallUsage;
  usageLedgerIds?: string[];
  /**
   * What the provider said, shortened and with anything key-like removed
   * (providerMessage). Only the settings check shows it, to the person who
   * typed the key. It is not enumerable, so it never reaches a log, a
   * diagnostic or an activity row.
   */
  declare readonly providerMessage?: string;
  constructor(public code: LlmFailureCode, public uncertain = false, public beforeInference = false) { super(code); }
  withProviderMessage(raw: unknown) {
    const message = providerMessage(raw);
    if (message) Object.defineProperty(this, "providerMessage", { value: message, enumerable: false, configurable: true });
    return this;
  }
}

const MESSAGE_LIMIT = 240;
/**
 * The readable part of a provider's error: `error.message`, `message`,
 * `detail` or a short plain-text body. Long tokens, key-like strings and email
 * addresses are removed, since a provider may echo part of the request.
 */
export function providerMessage(raw: unknown): string | undefined {
  let value: unknown = raw;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text || /^<|<html/i.test(text)) return undefined;
    try { value = JSON.parse(text); } catch { value = text; }
  }
  const pick = (node: unknown, depth = 0): string | undefined => {
    if (typeof node === "string") return node;
    if (!node || typeof node !== "object" || depth > 3) return undefined;
    const record = node as Record<string, unknown>;
    for (const key of ["error", "message", "detail", "msg"]) {
      const found = pick(record[key], depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  const picked = pick(value);
  if (!picked) return undefined;
  const clean = picked
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[address]")
    .replace(/\b(?:sk|pk|rk|ak|key|bearer)[-_][\w-]{6,}/gi, "[key]")
    .replace(/[A-Za-z0-9_\-+/=]{32,}/g, "[…]")
    .replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  return clean.length > MESSAGE_LIMIT ? clean.slice(0, MESSAGE_LIMIT - 1).trimEnd() + "…" : clean;
}

type Stage = LlmFailureDiagnostic["stage"];
const causes = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "ABORT_ERR"]);

/** Never retains raw exception messages, response bodies, headers, endpoints or credentials. */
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

/**
 * The one mapping from an HTTP status to a failure, for every adapter and the
 * OpenClaw gateway. Of the two mappings this replaces, it keeps the one that
 * describes what the provider said:
 *
 * - 401/403: the key was rejected (authentication_failed). 402: no balance.
 * - 429: rate limited, so routing rests the connection for a minute. The
 *   Albarque broker's `x-albarque-capacity: wait` on a 429 (capacity_wait) or
 *   413 (capacity_request_too_large) is our own capacity, not the provider's,
 *   and leaves its health alone.
 * - 408 and 5xx: the provider is unreachable or failing, so it rests for a
 *   minute. A 5xx may have run the model, so it is uncertain.
 * - Any other 4xx, such as a 400: the provider refused this request. That is
 *   not an outage, so it is invalid_output (health "degraded", no cooldown),
 *   not unreachable. The old Anthropic adapter rested the connection for a
 *   minute on a 400, which blocked every other workflow for a request-shape
 *   problem in one of them.
 *
 * Every status below 500 is refused before inference.
 */
export function failureForStatus(status: number, options: { capacity?: string | null; stage?: Stage } = {}): LlmCallFailure {
  const stage = options.stage ?? "provider_http";
  const code: LlmFailureCode =
    status === 413 && options.capacity === "wait" ? "capacity_request_too_large"
    : status === 429 && options.capacity === "wait" ? "capacity_wait"
    : status === 401 || status === 403 ? "authentication_failed"
    : status === 402 ? "insufficient_balance"
    : status === 429 ? "rate_limited"
    : status === 408 || status >= 500 ? "unreachable"
    : status >= 400 ? "invalid_output"
    : "unreachable";
  const before = stage === "connection_resolution" || status < 500;
  const failure = new LlmCallFailure(code, !before, before);
  failure.diagnostic = { stage, httpStatus: status };
  return failure;
}

export function httpFailure(response: Response, stage: Stage = "provider_http"): LlmCallFailure {
  const failure = failureForStatus(response.status, { capacity: response.headers.get("x-albarque-capacity"), stage });
  const id = response.headers.get("x-request-id") ?? response.headers.get("request-id");
  if (id && /^[A-Za-z0-9_-]{1,100}$/.test(id) && !/secret|token|bearer|api.?key/i.test(id)) failure.diagnostic!.requestId = id;
  return failure;
}

/** The failure codes a runtime may report itself, such as the OpenClaw gateway's error code. */
export function knownFailureCode(code: unknown): LlmFailureCode | undefined {
  return ["insufficient_balance", "authentication_failed", "rate_limited", "invalid_output", "unreachable"].includes(code as string)
    ? code as LlmFailureCode : undefined;
}
