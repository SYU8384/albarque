import { setTimeout as sleep } from "node:timers/promises";
import { diagnosedFailure, httpFailure, LlmCallFailure } from "./failure";

/** Replies that mean "try again shortly": rate limits and passing server errors. */
const RETRYABLE = new Set([429, 500, 502, 503, 529]);
const DELAYS_MS = [1_000, 4_000];
/** A provider asking for a longer wait than this is left to the routing cooldown. */
const MAX_WAIT_MS = 20_000;

/**
 * Tries a model request again before reporting a rate limit or server error.
 * The desktop app has one model, so without this a single busy reply fails the
 * task and rests the connection for a minute. A network error is not retried:
 * the request may already be running. The hosted broker owns its own retries.
 */
export function retryingFetch(fetcher: typeof fetch): typeof fetch {
  return async (url, init) => {
    for (let attempt = 0; ; attempt++) {
      const response = await fetcher(url, init);
      if (!RETRYABLE.has(response.status) || attempt >= DELAYS_MS.length) return response;
      // The broker's own capacity answer is not a provider rate limit.
      if (response.headers.get("x-albarque-capacity") === "wait") return response;
      const asked = Number(response.headers.get("retry-after"));
      const wait = asked > 0 ? asked * 1000 : DELAYS_MS[attempt];
      if (wait > MAX_WAIT_MS) return response;
      try { await sleep(wait, undefined, { signal: init?.signal ?? undefined }); }
      catch { return response; }
      await response.body?.cancel().catch(() => {});
    }
  };
}

const ERROR_BODY_BYTES = 8_000;
const ERROR_BODY_WAIT_MS = 3_000;
/** The start of an error reply, read briefly, so a slow or huge body cannot hold up the failure. */
async function errorBody(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + ERROR_BODY_WAIT_MS;
  try {
    while (text.length < ERROR_BODY_BYTES) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
      const part = await Promise.race([
        reader.read(),
        new Promise<null>(resolve => { timer = globalThis.setTimeout(() => resolve(null), left); }),
      ]).finally(() => globalThis.clearTimeout(timer));
      if (!part || part.done) break;
      text += decoder.decode(part.value, { stream: true });
    }
    return text.slice(0, ERROR_BODY_BYTES);
  } catch {
    return undefined;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function readUsageId(response: Response): string | undefined {
  const value = response.headers?.get?.("x-albarque-usage-id")?.trim();
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
}

/**
 * The fetch every adapter uses. It retries on the desktop, turns network
 * errors and non-2xx replies into one set of failures (failure.ts), and keeps
 * the broker's usage ledger id whatever the outcome. Adapters only read a
 * successful body.
 */
export function modelTransport(fetcher: typeof fetch, desktop: boolean) {
  const send = desktop ? retryingFetch(fetcher) : fetcher;
  const ledger: string[] = [];
  const transport: typeof fetch = async (url, init) => {
    let response: Response;
    try { response = await send(url, init); }
    catch (error) { throw diagnosedFailure(error, "provider_http"); }
    const id = readUsageId(response);
    if (id) ledger.push(id);
    if (!response.ok) {
      const body = await errorBody(response);
      throw httpFailure(response).withProviderMessage(body);
    }
    if (!response.body) throw new LlmCallFailure("unreachable", true);
    return response;
  };
  return { transport, ledger };
}
