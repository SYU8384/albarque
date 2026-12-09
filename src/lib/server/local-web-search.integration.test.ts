// @vitest-environment node
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";
import { createLocalSupabaseClient } from "./local-db/client";
import { removeLocalAiProvider, saveLocalAiProvider } from "./local-ai";
import { anthropicStream } from "./model-call/testing";
import { braveSearch, localWebSearch, providerSearch, readWebSearchStatus, removeWebSearchKey, saveWebSearchKey, tavilySearch, WebSearchError } from "./local-web-search";

let database: LocalDatabase;
let db: ReturnType<typeof createLocalSupabaseClient>;

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  db = createLocalSupabaseClient("service_role", async () => database);
}, 120_000);
afterAll(async () => { await database?.close(); });
beforeEach(() => {
  vi.stubEnv("ALBARQUE_DESKTOP", "1");
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS", "");
});
afterEach(async () => {
  await removeLocalAiProvider(db).catch(() => undefined);
  await database.pg.exec("delete from public.local_web_search_credentials;");
  vi.unstubAllEnvs();
});

const signal = () => AbortSignal.timeout(5_000);
const passes = vi.fn(async () => {});
type Call = { url: string; init: RequestInit };
/** Replies to every request with this stream. */
function streamFetch(reply: () => Response) {
  const calls: Call[] = [];
  const fetcher = (async (url: string | URL, init: RequestInit = {}) => { calls.push({ url: String(url), init }); return reply(); }) as typeof fetch;
  return { fetcher, calls };
}
function fakeFetch(status: number, body: unknown) {
  const calls: Call[] = [];
  const fetcher = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetcher, calls };
}
const braveBody = { web: { results: [
  { title: "Grant call", url: "https://funder.example.org/call", description: "Apply by <strong>1 March</strong>." },
  { title: "Same again", url: "https://funder.example.org/call", description: "duplicate" },
  { title: "Router", url: "http://192.168.1.1/", description: "local" },
] } };

describe("search services", () => {
  it("sends the Brave key in its header and reads the results", async () => {
    const { fetcher, calls } = fakeFetch(200, braveBody);
    const hits = await braveSearch("brave-key", "grant call", 5, signal(), fetcher);
    expect(new URL(calls[0].url).searchParams.get("q")).toBe("grant call");
    expect((calls[0].init.headers as Record<string, string>)["X-Subscription-Token"]).toBe("brave-key");
    expect(hits[0]).toEqual({ title: "Grant call", url: "https://funder.example.org/call", snippet: "Apply by <strong>1 March</strong>." });
  });

  it("sends the Tavily key as a bearer token and reads the results", async () => {
    const { fetcher, calls } = fakeFetch(200, { results: [{ title: "Doc", url: "https://docs.example.com/a", content: "Text" }] });
    expect(await tavilySearch("tvly-key", "docs", 3, signal(), fetcher)).toEqual([{ title: "Doc", url: "https://docs.example.com/a", snippet: "Text" }]);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer tvly-key");
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ query: "docs", max_results: 3 });
  });

  it("maps rejected keys and rate limits", async () => {
    await expect(braveSearch("k", "q", 1, signal(), fakeFetch(401, {}).fetcher)).rejects.toMatchObject({ code: "authentication_failed", retryable: false });
    await expect(tavilySearch("k", "q", 1, signal(), fakeFetch(429, {}).fetcher)).rejects.toMatchObject({ code: "rate_limited", retryable: true });
    await expect(tavilySearch("k", "q", 1, signal(), fakeFetch(502, {}).fetcher)).rejects.toMatchObject({ code: "unreachable", retryable: true });
  });

  const claude = { baseUrl: "https://api.anthropic.com/v1", apiKey: "sk-ant", protocol: "anthropic" as const };
  it("reads Anthropic search results with snippets from the citations", async () => {
    const { fetcher, calls } = streamFetch(() => anthropicStream([
      { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "grant" } },
      { type: "web_search_tool_result", tool_use_id: "srv_1", content: [
        { type: "web_search_result", url: "https://a.example.com/", title: "A", encrypted_content: "x" },
        { type: "web_search_result", url: "https://b.example.com/", title: "B", encrypted_content: "y" },
      ] },
      { type: "text", text: "A says so.", citations: [{ type: "web_search_result_location", url: "https://a.example.com/", title: "A", cited_text: "The deadline is 1 March." }] },
    ]));
    expect(await providerSearch(claude, "claude-example", "grant", 5, signal(), fetcher)).toEqual([
      { title: "A", url: "https://a.example.com/", snippet: "The deadline is 1 March." },
      { title: "B", url: "https://b.example.com/", snippet: "" },
    ]);
    const sent = JSON.parse(String(calls[0].init.body));
    expect(sent.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 1 }]);
    expect(sent).not.toHaveProperty("temperature");
  });

  it("treats an Anthropic search error object as a failed search, and no search block as unavailable", async () => {
    await expect(providerSearch(claude, "claude-example", "q", 5, signal(), streamFetch(() => anthropicStream([
      { type: "web_search_tool_result", tool_use_id: "srv_1", content: { type: "web_search_tool_result_error", error_code: "unavailable" } },
    ])).fetcher)).rejects.toMatchObject({ code: "unreachable", retryable: true });
    await expect(providerSearch(claude, "claude-example", "q", 5, signal(), streamFetch(() => anthropicStream([{ type: "text", text: "I can't search." }])).fetcher)).rejects.toMatchObject({ code: "search_unavailable" });
  });

  it("maps a rejected provider key the way a search service's is mapped", async () => {
    await expect(providerSearch(claude, "claude-example", "q", 5, signal(), fakeFetch(401, {}).fetcher)).rejects.toMatchObject({ code: "authentication_failed", retryable: false });
  });
});

describe("which search the app uses", () => {
  it("is unavailable with no provider and no key", async () => {
    expect(await readWebSearchStatus(db)).toEqual({ mode: "none", keyProvider: null, keyHint: null });
    await expect(localWebSearch({ query: "q", count: 3, signal: signal(), db })).rejects.toMatchObject({ code: "search_unavailable" });
  });

  it("uses the provider's own search for OpenAI and Claude, and nothing for other providers", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-openai-1234", model: "gpt-6-luna" }, db, passes);
    expect((await readWebSearchStatus(db)).mode).toBe("openai");
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "anthropic", apiKey: "sk-ant-1234", model: "claude-example" }, db, passes);
    expect((await readWebSearchStatus(db)).mode).toBe("anthropic");
    const { fetcher, calls } = streamFetch(() => anthropicStream([{ type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url: "https://a.example.com/", title: "A" }] }]));
    expect(await localWebSearch({ query: "q", count: 3, signal: signal(), db, fetcher })).toEqual({ query: "q", results: [{ title: "A", url: "https://a.example.com/", snippet: "" }] });
    expect(calls[0].url).toBe("https://api.anthropic.com/v1/messages");
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "compatible", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "llama" }, db, passes);
    expect((await readWebSearchStatus(db)).mode).toBe("none");
  });

  it("prefers a saved key, and cleans the results", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "anthropic", apiKey: "sk-ant-1234", model: "claude-example" }, db, passes);
    await saveWebSearchKey({ provider: "brave", apiKey: "brave-secret-key-9876" }, db, fakeFetch(200, { web: { results: [] } }).fetcher);
    const { fetcher, calls } = fakeFetch(200, braveBody);
    expect(await localWebSearch({ query: "grant call", count: 5, signal: signal(), db, fetcher })).toEqual({
      query: "grant call",
      results: [{ title: "Grant call", url: "https://funder.example.org/call", snippet: "Apply by 1 March." }],
    });
    expect(calls[0].url).toContain("api.search.brave.com");
  });

  it("records a search through the AI provider as one priced model request", async () => {
    await database.pg.exec("delete from public.llm_request_activity;");
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "anthropic", apiKey: "sk-ant-1234", model: "claude-opus-5-5" }, db, passes);
    const { fetcher } = streamFetch(() => anthropicStream(
      [{ type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url: "https://a.example.com/", title: "A" }] }],
      { usage: { input_tokens: 2_000, output_tokens: 300 } },
    ));
    await localWebSearch({ query: "q", count: 3, signal: signal(), db, fetcher,
      requester: { userId: "00000000-0000-4000-8000-000000000001", usageContext: { taskKind: "chat_run", taskId: "run-1" } } });
    const { rows } = await database.pg.query<Record<string, unknown>>("select * from public.llm_request_activity");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: "00000000-0000-4000-8000-000000000001", workflow: "chat", outcome: "success",
      input_tokens: 2_000, output_tokens: 300, cost_source: "catalog",
      context_ids: { surface: "web_search", taskKind: "chat_run", taskId: "run-1" },
    });
    expect(rows[0].connection_id).toEqual(expect.any(String));
    expect(rows[0].model_id).toEqual(expect.any(String));
    expect(Number(rows[0].cost_nano_usd)).toBeGreaterThan(0);
  });

  it("does not record a search that went to a search key", async () => {
    await database.pg.exec("delete from public.llm_request_activity;");
    await saveWebSearchKey({ provider: "brave", apiKey: "brave-secret-key-9876" }, db, fakeFetch(200, { web: { results: [] } }).fetcher);
    await localWebSearch({ query: "q", count: 3, signal: signal(), db, fetcher: fakeFetch(200, braveBody).fetcher });
    expect((await database.pg.query("select 1 from public.llm_request_activity")).rows).toHaveLength(0);
  });

  it("refuses outside the desktop app", async () => {
    vi.stubEnv("ALBARQUE_DESKTOP", "");
    await expect(readWebSearchStatus(db)).rejects.toBeInstanceOf(WebSearchError);
    await expect(localWebSearch({ query: "q", count: 1, signal: signal(), db })).rejects.toMatchObject({ code: "not_desktop" });
  });
});

describe("the search key", () => {
  it("is tested, stored only in encrypted form, shown masked, and removable", async () => {
    const { fetcher, calls } = fakeFetch(200, { results: [] });
    const status = await saveWebSearchKey({ provider: "tavily", apiKey: "  tvly-plain-visible-key  " }, db, fetcher);
    expect(calls).toHaveLength(1);
    expect(status).toMatchObject({ mode: "key", keyProvider: "tavily" });
    expect(status.keyHint).not.toContain("plain-visible");
    const { rows } = await database.pg.query<{ provider: string; encrypted_key: string }>("select provider, encrypted_key from public.local_web_search_credentials");
    expect(rows).toHaveLength(1);
    expect(rows[0].encrypted_key).not.toContain("tvly-plain-visible-key");
    expect(await removeWebSearchKey(db)).toEqual({ mode: "none", keyProvider: null, keyHint: null });
  });

  it("changes nothing when the test search fails or the key is malformed", async () => {
    await saveWebSearchKey({ provider: "brave", apiKey: "brave-first-key" }, db, fakeFetch(200, { web: { results: [] } }).fetcher);
    await expect(saveWebSearchKey({ provider: "tavily", apiKey: "tvly-bad" }, db, fakeFetch(401, {}).fetcher)).rejects.toMatchObject({ code: "authentication_failed" });
    const refused = fakeFetch(200, {});
    await expect(saveWebSearchKey({ provider: "brave", apiKey: "has space" }, db, refused.fetcher)).rejects.toMatchObject({ code: "invalid_key" });
    await expect(saveWebSearchKey({ provider: "google", apiKey: "k" }, db, refused.fetcher)).rejects.toMatchObject({ code: "invalid_key" });
    expect(refused.calls).toHaveLength(0);
    expect((await readWebSearchStatus(db)).keyProvider).toBe("brave");
  });

  it("is ignored when it can no longer be decrypted", async () => {
    await saveWebSearchKey({ provider: "brave", apiKey: "brave-first-key" }, db, fakeFetch(200, { web: { results: [] } }).fetcher);
    vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
    expect((await readWebSearchStatus(db)).mode).toBe("none");
  });
});
