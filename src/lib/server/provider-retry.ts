import { setTimeout as sleep } from "node:timers/promises";

/** Replies that mean "try again shortly": rate limits and passing server errors. */
const RETRYABLE = new Set([429, 500, 502, 503, 529]);
const DELAYS_MS = [1_000, 4_000];
/** A provider asking for a longer wait than this is left to the routing cooldown. */
const MAX_WAIT_MS = 20_000;

/**
 * Tries a model request again before reporting a rate limit or server error.
 * The desktop app has one model, so without this a single busy reply fails the
 * task and rests the connection for a minute. A network error is not retried:
 * the request may already be running.
 */
export function retryingFetch(fetcher: typeof fetch): typeof fetch {
  return async (url, init) => {
    for (let attempt = 0; ; attempt++) {
      const response = await fetcher(url, init);
      if (!RETRYABLE.has(response.status) || attempt >= DELAYS_MS.length) return response;
      const asked = Number(response.headers.get("retry-after"));
      const wait = asked > 0 ? asked * 1000 : DELAYS_MS[attempt];
      if (wait > MAX_WAIT_MS) return response;
      try { await sleep(wait, undefined, { signal: init?.signal ?? undefined }); }
      catch { return response; }
      await response.body?.cancel().catch(() => {});
    }
  };
}
