import type { RuntimeEnv } from "./agent-runtime";

export type OpenClawGatewaySelection = {
  modelRef: string;
  connection: { runtime_ref: string; applied_version: number };
};

export type OpenClawGatewayResult =
  | { ok: true; response: Response }
  | { ok: false; status: number; code: unknown; beforeInference: boolean };

export function openClawChatUrl(env: RuntimeEnv) {
  const baseUrl = env.OPENCLAW_GATEWAY_URL?.replace(/\/+$/, "");
  const path = env.OPENCLAW_HTTP_PATH ?? "/v1/chat/completions";
  return `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

/** Shared OpenClaw gateway chat-completion POST: URL, auth, routing headers, and error-body mapping. */
export async function postOpenClawChatCompletion(
  env: RuntimeEnv,
  input: {
    selection: OpenClawGatewaySelection;
    sessionKey: string;
    body: string;
    idempotencyKey?: string;
    locale?: string;
    signal?: AbortSignal;
  },
): Promise<OpenClawGatewayResult> {
  let response = await fetch(openClawChatUrl(env), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/vnd.openclaw.chat-result+json",
      ...(env.OPENCLAW_GATEWAY_TOKEN
        ? { Authorization: `Bearer ${env.OPENCLAW_GATEWAY_TOKEN}` }
        : {}),
      "x-openclaw-model": input.selection.modelRef,
      "x-openclaw-connection": input.selection.connection.runtime_ref,
      "x-openclaw-connection-version": String(input.selection.connection.applied_version),
      "x-openclaw-session-key": input.sessionKey,
      ...(input.locale && input.locale !== "en" ? { "Accept-Language": input.locale } : {}),
      ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
    },
    signal: input.signal,
    body: input.body,
  });

  if (
    response.ok &&
    response.headers.get("content-type")?.split(";")[0].trim() ===
      "application/vnd.openclaw.chat-result+json"
  ) {
    const envelope = await response.json();
    if (
      !envelope ||
      !Number.isInteger(envelope.status) ||
      !(envelope.status === 200 || (envelope.status >= 400 && envelope.status <= 599)) ||
      !envelope.body ||
      typeof envelope.body !== "object" ||
      Array.isArray(envelope.body) ||
      (envelope.actualModel !== undefined && typeof envelope.actualModel !== "string")
    ) {
      throw new Error("Invalid gateway completion envelope");
    }
    const headers = new Headers(response.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    headers.delete("content-encoding");
    if (envelope.actualModel) headers.set("x-openclaw-actual-model", envelope.actualModel);
    response = new Response(JSON.stringify(envelope.body), { status: envelope.status, headers });
  }

  if (!response.ok) {
    let code: unknown;
    let beforeInference = false;
    try {
      const error = (await response.json())?.error;
      code = error?.code;
      beforeInference = error?.before_inference === true;
    } catch {
      /* Do not expose raw gateway bodies. */
    }
    return { ok: false, status: response.status, code, beforeInference };
  }
  return { ok: true, response };
}
