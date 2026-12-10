import { updateLinkCanFetch } from "@/lib/updates-related-links";

export type ProductWebTool = "web_search" | "web_fetch";

type RestrictedToolInput = {
  agentId: string;
  sessionKey: string;
  tool: ProductWebTool;
  urlPolicy?: "updates-links";
  args: Record<string, unknown>;
  idempotencyKey: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

type ProductWebEnv = {
  ALBARQUE_DESKTOP?: string;
  ALBARQUE_RUNTIME_URL?: string;
  ALBARQUE_RUNTIME_TOKEN?: string;
};

export class ProductWebToolError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = true) {
    super(message);
    this.name = "ProductWebToolError";
    this.retryable = retryable;
  }
}

export async function invokeProductWebTool(
  input: RestrictedToolInput,
  env: ProductWebEnv = process.env as ProductWebEnv,
) {
  if (env.ALBARQUE_DESKTOP === "1") return invokeLocalWebTool(input);
  const gatewayUrl = env.ALBARQUE_RUNTIME_URL?.trim().replace(/\/+$/, "");
  if (!gatewayUrl) throw new ProductWebToolError("Research gateway is not configured.", false);
  if(!env.ALBARQUE_RUNTIME_TOKEN?.trim())throw new ProductWebToolError("Research transport is unavailable.",false);
  const target=new URL(gatewayUrl);
  if((target.protocol!=="https:"&&!(target.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(target.hostname)))||target.username||target.password||target.search||target.hash)throw new ProductWebToolError("Research transport configuration is invalid.",false);
  input.signal?.throwIfAborted();
  const args = validateRestrictedToolArgs(input.tool, input.args);
  if(input.urlPolicy && (input.tool!=="web_fetch" || !updateLinkCanFetch(String(args.url))))throw new ProductWebToolError("Update link URL is not safe for automatic fetching.",false);
  // A distinct endpoint makes old transports fail closed, rather than ignoring the policy.
  const path = input.urlPolicy ? "/tools/updates-links" : "/tools/invoke";
  const controller = new AbortController();
  const onAbort = () => controller.abort(input.signal?.reason);
  input.signal?.addEventListener("abort", onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error("Restricted tool timed out.")), Math.min(Math.max(input.timeoutMs ?? 30_000, 1_000), 60_000));

  try {
    const response = await fetch(`${gatewayUrl}${path.startsWith("/") ? path : `/${path}`}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(env.ALBARQUE_RUNTIME_TOKEN ? { Authorization: `Bearer ${env.ALBARQUE_RUNTIME_TOKEN}` } : {}),
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({
        agentId: input.agentId,
        sessionKey: input.sessionKey,
        tool: input.tool,
        args,
        idempotencyKey: input.idempotencyKey,
      }),
      signal: controller.signal,
      redirect:"error",
    });
    if (response.status === 202) {
      throw new ProductWebToolError(`Research ${input.tool} is still running; result lookup will retry.`, true);
    }
    if (!response.ok) {
      throw new ProductWebToolError(
        `Research ${input.tool} failed with HTTP ${response.status}.`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }
    return await response.json() as unknown;
  } catch (error) {
    if (error instanceof ProductWebToolError) throw error;
    if (controller.signal.aborted) throw new ProductWebToolError(`Research ${input.tool} was cancelled or timed out.`, true);
    throw new ProductWebToolError(`Research ${input.tool} could not be reached.`, true);
  } finally {
    clearTimeout(timeout);
    input.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Results by idempotency key, so a retried step doesn't search or read twice.
 * The hosted gateway kept the same kind of record.
 */
const localResults = new Map<string, { value: unknown; expires: number }>();
const LOCAL_RESULT_TTL_MS = 15 * 60_000;

/** The desktop app has no research gateway: search and reading run here (Phase 4f-iii). */
async function invokeLocalWebTool(input: RestrictedToolInput) {
  input.signal?.throwIfAborted();
  const args = validateRestrictedToolArgs(input.tool, input.args);
  if (input.urlPolicy && (input.tool !== "web_fetch" || !updateLinkCanFetch(String(args.url)))) throw new ProductWebToolError("Update link URL is not safe for automatic fetching.", false);
  const cacheKey = `${input.tool}:${input.idempotencyKey}`;
  const now = Date.now();
  const cached = localResults.get(cacheKey);
  if (cached && cached.expires > now) return cached.value;
  const timeout = AbortSignal.timeout(Math.min(Math.max(input.timeoutMs ?? 30_000, 1_000), 60_000));
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const [{ fetchPublicPage, WebFetchError }, { localWebSearch, WebSearchError }] = await Promise.all([import("./local-web-fetch"), import("./local-web-search")]);
  let value: unknown;
  try {
    value = input.tool === "web_search"
      ? await localWebSearch({ query: String(args.query), count: Number(args.count), signal,
          requester: { userId: input.agentId.startsWith("product-user:") ? input.agentId.slice("product-user:".length) : undefined, usageContext: { sessionKey: input.sessionKey } } })
      : await fetchPublicPage({ url: String(args.url), maxChars: Number(args.maxChars), signal, allow: input.urlPolicy ? updateLinkCanFetch : undefined });
  } catch (error) {
    if (error instanceof WebFetchError) throw new ProductWebToolError(error.message, error.retryable);
    if (error instanceof WebSearchError) {
      throw new ProductWebToolError(error.code === "search_unavailable"
        ? "Web search is unavailable: the AI provider has no web search. Add a Brave Search or Tavily key in Settings, AI assistance."
        : `Web search failed (${error.code}).`, error.retryable);
    }
    if (signal.aborted) throw new ProductWebToolError(`Research ${input.tool} was cancelled or timed out.`, true);
    throw new ProductWebToolError(`Research ${input.tool} could not be completed.`, true);
  }
  for (const [key, entry] of localResults) if (entry.expires <= now || localResults.size > 200) localResults.delete(key);
  localResults.set(cacheKey, { value, expires: now + LOCAL_RESULT_TTL_MS });
  return value;
}

function validateRestrictedToolArgs(tool: ProductWebTool, args: Record<string, unknown>) {
  if (tool === "web_search") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query || query.length > 240) throw new ProductWebToolError("Search query is invalid.", false);
    return { query, count: Math.min(Math.max(Number(args.count) || 10, 1), 10) };
  }

  const url = typeof args.url === "string" ? args.url.trim() : "";
  if (!isAllowedPublicFetchUrl(url)) throw new ProductWebToolError("Fetch URL must be public HTTP(S).", false);
  return { url, extractMode: "markdown", maxChars: Math.min(Math.max(Number(args.maxChars) || 20_000, 1_000), 20_000) };
}

export function isAllowedPublicFetchUrl(value: string) {
  if (!isPublicHttpUrl(value)) return false;
  const hostname = new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname === "::1") return false;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((octet) => octet > 255)) return false;
    if (octets[0] === 10 || octets[0] === 127 || octets[0] === 0 || (octets[0] === 169 && octets[1] === 254) || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] === 192 && octets[1] === 168)) return false;
  }
  if (/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(hostname)) return false;
  return true;
}

function isPublicHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}
