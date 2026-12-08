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
      await response.body?.cancel().catch(() => {});
      throw httpFailure(response);
    }
    if (!response.body) throw new LlmCallFailure("unreachable", true);
    return response;
  };
  return { transport, ledger };
}
