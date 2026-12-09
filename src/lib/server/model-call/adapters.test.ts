// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { callConnection, LlmCallFailure, type ModelProtocol, type ModelStopReason, type ModelTurn, type ModelUsage } from "./index";
import { anthropicStream, chatStream } from "./testing";
import { chatCompletionsEffort } from "./adapters";

/*
 * One contract for every provider format. Each adapter is driven through the
 * module's unrouted entry point against a fake provider that speaks its wire
 * format; the expectations are the same for all of them.
 */
type Reply = { text?: string; toolCall?: { id: string; name: string; arguments: string }; stop: ModelStopReason; usage?: ModelUsage };

const usageOf = (usage: ModelUsage | undefined) => usage ?? { freshInputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 3, reasoningTokens: 0 };
const openAiCounts = (u: ModelUsage, input = "prompt_tokens", output = "completion_tokens", details = "prompt_tokens_details") => ({
  [input]: u.freshInputTokens + u.cacheReadTokens + u.cacheWriteTokens, [output]: u.outputTokens,
  [details]: { cached_tokens: u.cacheReadTokens, cache_write_tokens: u.cacheWriteTokens },
});

type Format = {
  name: string; protocol: ModelProtocol; baseUrl: string; model: string; path: string;
  reply(reply: Reply): Response;
  /** Where the request carries the JSON schema. */
  schemaOf(body: Record<string, any>): unknown;
};

const FORMATS: Format[] = [
  {
    name: "chat completions", protocol: "openai", baseUrl: "https://provider.test/v1", model: "gpt-test", path: "/chat/completions",
    reply: r => chatStream({ text: r.text, toolCalls: r.toolCall ? [r.toolCall] : [] },
      { finish: { end: "stop", truncated: "length", tool_use: "tool_calls", refused: "content_filter", other: "weird" }[r.stop], usage: openAiCounts(usageOf(r.usage)) }),
    schemaOf: body => body.response_format?.json_schema,
  },
  {
    name: "Responses", protocol: "openai-responses", baseUrl: "https://provider.test/v1", model: "gpt-test", path: "/responses",
    reply: r => Response.json({
      id: "resp_test", status: r.stop === "truncated" || r.stop === "refused" || r.stop === "other" ? "incomplete" : "completed",
      ...(r.stop === "truncated" ? { incomplete_details: { reason: "max_output_tokens" } } : r.stop === "refused" ? { incomplete_details: { reason: "content_filter" } } : {}),
      output: [
        ...(r.text !== undefined ? [{ type: "message", content: [{ type: "output_text", text: r.text }] }] : []),
        ...(r.toolCall ? [{ type: "function_call", call_id: r.toolCall.id, name: r.toolCall.name, arguments: r.toolCall.arguments }] : []),
      ],
      usage: openAiCounts(usageOf(r.usage), "input_tokens", "output_tokens", "input_tokens_details"),
    }),
    schemaOf: body => body.text?.format,
  },
  {
    name: "Anthropic Messages", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-5-5", path: "/messages",
    reply: r => {
      const u = usageOf(r.usage);
      return anthropicStream([
        ...(r.text !== undefined ? [{ type: "text", text: r.text }] : []),
        ...(r.toolCall ? [{ type: "tool_use", id: r.toolCall.id, name: r.toolCall.name, input: JSON.parse(r.toolCall.arguments) }] : []),
      ], { stop: { end: "end_turn", truncated: "max_tokens", tool_use: "tool_use", refused: "refusal", other: "pause_turn" }[r.stop],
        usage: { input_tokens: u.freshInputTokens, cache_read_input_tokens: u.cacheReadTokens, cache_creation_input_tokens: u.cacheWriteTokens, output_tokens: u.outputTokens } });
    },
    schemaOf: body => body.output_config?.format,
  },
];

/** A fake provider. A Response answers one request; pass a function to answer every remaining request. */
function provider(...responses: Array<Response | Error | (() => Response)>) {
  const requests: Array<{ url: string; body: Record<string, any>; headers: Record<string, string> }> = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> });
    const next = responses.length > 1 ? responses.shift()! : responses[0];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  }) as unknown as typeof fetch & { mock: { calls: unknown[][] } };
  return { fetcher, requests };
}
const turn: ModelTurn = { messages: [{ role: "system", content: "Answer in JSON." }, { role: "user", content: "Hello" }] };
const tool = { type: "function" as const, function: { name: "search", description: "Search notes.", parameters: { type: "object", properties: { q: { type: "string" } } } } };
const call = (format: Format, fetcher: typeof fetch, request: ModelTurn = turn, model = format.model, baseUrl = format.baseUrl) =>
  callConnection({ baseUrl, apiKey: "secret", protocol: format.protocol }, model, request, { fetcher });

afterEach(() => { vi.unstubAllEnvs(); });

describe.each(FORMATS)("$name adapter", format => {
  it.each(["end", "truncated", "refused", "other"] as const)("reports a %s stop in the shared vocabulary", async stop => {
    const { fetcher } = provider(format.reply({ text: "{\"ok\":true}", stop }));
    const reply = await call(format, fetcher);
    expect(reply.stopReason).toBe(stop);
    expect(reply.text).toBe("{\"ok\":true}");
  });

  it("returns tool calls as a tool_use stop with an assistant message ready to send back", async () => {
    const { fetcher, requests } = provider(format.reply({ toolCall: { id: "call_1", name: "search", arguments: "{\"q\":\"x\"}" }, stop: "tool_use" }), format.reply({ text: "{}", stop: "end" }));
    const reply = await call(format, fetcher, { ...turn, tools: [tool] });
    expect(reply.stopReason).toBe("tool_use");
    expect(reply.toolCalls).toEqual([{ id: "call_1", type: "function", function: { name: "search", arguments: "{\"q\":\"x\"}" } }]);
    // The conversation continues with the provider's own record of the turn.
    await call(format, fetcher, { messages: [...turn.messages, reply.assistantMessage, { role: "tool", tool_call_id: "call_1", content: "found" }], tools: [tool] });
    expect(JSON.stringify(requests[1].body)).toContain("call_1");
  });

  it("splits input into fresh tokens, cache reads and cache writes", async () => {
    const usage = { freshInputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 50, outputTokens: 20, reasoningTokens: 0 };
    const { fetcher } = provider(format.reply({ text: "{}", stop: "end", usage }));
    expect((await call(format, fetcher)).usage).toEqual(usage);
  });

  it("asks for the caller's JSON schema", async () => {
    const schema = { name: "answer", schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } };
    const { fetcher, requests } = provider(format.reply({ text: "{\"ok\":true}", stop: "end" }));
    const reply = await call(format, fetcher, { ...turn, output: schema });
    expect(JSON.stringify(format.schemaOf(requests[0].body))).toContain("\"ok\":{\"type\":\"boolean\"}");
    expect(JSON.parse(reply.text)).toEqual({ ok: true });
  });

  it.each([
    [400, "invalid_output", false, true],
    [401, "authentication_failed", false, true],
    [403, "authentication_failed", false, true],
    [402, "insufficient_balance", false, true],
    [429, "rate_limited", false, true],
    [500, "unreachable", true, false],
    [503, "unreachable", true, false],
  ] as const)("maps HTTP %i to %s the same way as every other format", async (status, code, uncertain, beforeInference) => {
    const { fetcher } = provider(new Response("{\"error\":\"secret detail\"}", { status }));
    const failure = await call(format, fetcher).catch(error => error);
    expect(failure).toBeInstanceOf(LlmCallFailure);
    expect(failure).toMatchObject({ code, uncertain, beforeInference });
    expect(JSON.stringify(failure)).not.toContain("secret detail");
  });

  it("reports a lost connection as unreachable and possibly started", async () => {
    const { fetcher } = provider(new TypeError("fetch failed"));
    await expect(call(format, fetcher)).rejects.toMatchObject({ code: "unreachable", uncertain: true });
  });

  it("treats a reply cut off mid-stream as unreachable, not as an answer", async () => {
    const full = await format.reply({ text: "{\"ok\":true}", stop: "end" }).text();
    const { fetcher } = provider(new Response(full.slice(0, Math.floor(full.length / 2)), { headers: { "content-type": "text/event-stream" } }));
    await expect(call(format, fetcher)).rejects.toMatchObject({ code: expect.stringMatching(/unreachable|invalid_output/) });
  });

  it("retries rate limits and server errors twice on the desktop only", async () => {
    vi.stubEnv("ALBARQUE_DESKTOP", "1");
    // A provider's own Retry-After sets the wait; a millisecond keeps the test fast.
    const soon = { headers: { "retry-after": "0.001" } };
    const { fetcher } = provider(new Response("{}", { status: 429, ...soon }), new Response("{}", { status: 503, ...soon }), format.reply({ text: "{}", stop: "end" }));
    expect((await call(format, fetcher)).stopReason).toBe("end");
    expect(fetcher.mock.calls).toHaveLength(3);
    vi.stubEnv("ALBARQUE_DESKTOP", "");
    const once = provider(new Response("{}", { status: 429, ...soon }));
    await expect(call(format, once.fetcher)).rejects.toMatchObject({ code: "rate_limited" });
    expect(once.fetcher.mock.calls).toHaveLength(1);
  });

  it("does not retry the broker's own capacity answer", async () => {
    vi.stubEnv("ALBARQUE_DESKTOP", "1");
    const { fetcher } = provider(new Response("{}", { status: 429, headers: { "x-albarque-capacity": "wait" } }));
    await expect(call(format, fetcher)).rejects.toMatchObject({ code: "capacity_wait" });
    expect(fetcher.mock.calls).toHaveLength(1);
  });
});

describe("Claude requests", () => {
  const chat = FORMATS[0], anthropic = FORMATS[2];
  it.each([[chat, "anthropic/claude-sonnet-5-5"], [anthropic, "claude-sonnet-5-5"]] as const)("get at least 16,384 output tokens and no temperature (%s)", async (format, model) => {
    const { fetcher, requests } = provider(format.reply({ text: "{}", stop: "end" }));
    await call(format, fetcher, turn, model);
    expect(requests[0].body.max_tokens).toBeGreaterThanOrEqual(16_384);
    expect(requests[0].body).not.toHaveProperty("temperature");
  });

  it("send effort, native structured output and prompt caching only to api.anthropic.com", async () => {
    const schema = { name: "answer", schema: { type: "object", properties: { note: { type: "string", maxLength: 40 } }, required: ["note"] } };
    const direct = provider(() => anthropic.reply({ text: "{}", stop: "end" }));
    await callConnection({ baseUrl: "https://api.anthropic.com/v1", apiKey: "k", protocol: "anthropic" }, "claude-sonnet-5-5", { ...turn, output: schema }, { fetcher: direct.fetcher, effort: "high" });
    expect(direct.requests[0].body.output_config).toEqual({ effort: "high", format: { type: "json_schema",
      schema: { type: "object", properties: { note: { type: "string" } }, required: ["note"], additionalProperties: false } } });
    await callConnection({ baseUrl: "https://api.anthropic.com/v1", apiKey: "k", protocol: "anthropic" }, "claude-sonnet-5-5", { ...turn, tools: [tool] }, { fetcher: direct.fetcher });
    expect(direct.requests[1].body.cache_control).toEqual({ type: "ephemeral" });

    const gateway = provider(anthropic.reply({ text: "{}", stop: "end" }));
    await callConnection({ baseUrl: "https://gateway.test/v1", apiKey: "k", protocol: "anthropic" }, "claude-sonnet-5-5", { ...turn, output: schema, tools: undefined }, { fetcher: gateway.fetcher, effort: "high" });
    expect(gateway.requests[0].body).not.toHaveProperty("output_config");
    expect(gateway.requests[0].body).not.toHaveProperty("cache_control");
    // Without native structured output the schema goes in the instructions.
    expect(gateway.requests[0].body.system).toContain("\"maxLength\":40");
  });

  it("keeps older models that reject an effort without one", async () => {
    const { fetcher, requests } = provider(anthropic.reply({ text: "{}", stop: "end" }));
    await call(anthropic, fetcher, turn, "claude-sonnet-4-5");
    expect(requests[0].body.output_config?.effort).toBeUndefined();
  });

  it("caps MiniMax Flash at medium effort and keeps its temperature", async () => {
    const { fetcher, requests } = provider(anthropic.reply({ text: "{}", stop: "end" }));
    await call(anthropic, fetcher, turn, "MiniMax-M3.1-Flash", "https://api.minimax.test/anthropic/v1");
    expect(requests[0].body.output_config).toEqual({ effort: "medium" });
    expect(requests[0].body.temperature).toBe(0.3);
  });

  it("sends thinking blocks back unchanged in a tool loop", async () => {
    const first = anthropicStream([{ type: "thinking", thinking: "Plan.", signature: "sig" }, { type: "tool_use", id: "t1", name: "search", input: { q: "x" } }], { stop: "tool_use" });
    const { fetcher, requests } = provider(first, anthropic.reply({ text: "{}", stop: "end" }));
    const reply = await call(anthropic, fetcher, { ...turn, tools: [tool] });
    await call(anthropic, fetcher, { messages: [...turn.messages, reply.assistantMessage, { role: "tool", tool_call_id: "t1", content: "found" }], tools: [tool] });
    const assistant = requests[1].body.messages.find((m: { role: string }) => m.role === "assistant");
    expect(assistant.content[0]).toEqual({ type: "thinking", thinking: "Plan.", signature: "sig" });
    expect(assistant.content[1]).toMatchObject({ type: "tool_use", id: "t1", input: { q: "x" } });
  });
});

describe("web search", () => {
  it("reads Claude's cited pages", async () => {
    const { fetcher, requests } = provider(anthropicStream([
      { type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url: "https://a.example/", title: "A" }] },
      { type: "text", text: "A.", citations: [{ type: "web_search_result_location", url: "https://a.example/", cited_text: "Due Friday." }] },
    ]));
    const reply = await call(FORMATS[2], fetcher, { ...turn, webSearch: { maxResults: 3 } });
    expect(reply.searchResults).toEqual([{ title: "A", url: "https://a.example/", snippet: "Due Friday." }]);
    expect(requests[0].body.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 1 }]);
  });

  it("reads the Responses search citations, and none from an unfinished search", async () => {
    const output = [{ type: "web_search_call", status: "completed", action: { type: "search" } },
      { type: "message", content: [{ type: "output_text", text: "Docs\nPostgreSQL manual.", annotations: [{ type: "url_citation", url: "https://www.postgresql.org/docs/", title: "Docs", start_index: 22 }] }] }];
    const done = provider(Response.json({ status: "completed", output }));
    const reply = await call(FORMATS[1], done.fetcher, { ...turn, webSearch: { maxResults: 3 } });
    expect(reply.searchResults).toEqual([{ url: "https://www.postgresql.org/docs/", title: "Docs", snippet: "PostgreSQL manual" }]);
    expect(done.requests[0].body).toMatchObject({ tools: [{ type: "web_search" }], max_tool_calls: 1, max_output_tokens: 1300 });
    const cut = provider(Response.json({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output }));
    expect((await call(FORMATS[1], cut.fetcher, { ...turn, webSearch: { maxResults: 3 } })).searchResults).toBeUndefined();
  });

  it("is refused before any request by a format without one", async () => {
    const { fetcher } = provider(FORMATS[0].reply({ text: "{}", stop: "end" }));
    await expect(call(FORMATS[0], fetcher, { ...turn, webSearch: { maxResults: 3 } })).rejects.toMatchObject({ code: "invalid_output", beforeInference: true });
    expect(fetcher.mock.calls).toHaveLength(0);
  });
});

describe("chat completions reasoning level", () => {
  const at = (baseUrl: string, effort: "low" | "medium" | "high") => chatCompletionsEffort({ connection: { baseUrl, apiKey: "k", protocol: "openai" }, effort });
  it("asks Gemini for the task's level", () => {
    expect(at("https://generativelanguage.googleapis.com/v1beta/openai", "low")).toEqual({ reasoning_effort: "low" });
    expect(at("https://generativelanguage.googleapis.com/v1beta/openai", "high")).toEqual({ reasoning_effort: "high" });
  });
  it("turns DeepSeek's thinking off for low-effort tasks only", () => {
    expect(at("https://api.deepseek.com", "low")).toEqual({ thinking: { type: "disabled" } });
    expect(at("https://api.deepseek.com", "medium")).toEqual({});
  });
  it("sends nothing to other servers", () => {
    expect(at("https://openrouter.ai/api/v1", "low")).toEqual({});
    expect(at("not a url", "low")).toEqual({});
  });
});

describe("chat completions from gateways serving reasoning models", () => {
  const chat = FORMATS[0];
  const sse = (events: unknown[]) => new Response(events.map(e => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

  it("keeps thinking sent as `reasoning` apart from the answer, ready to send back", async () => {
    const { fetcher } = provider(sse([
      { choices: [{ index: 0, delta: { reasoning: "Thinking." } }] },
      { choices: [{ index: 0, delta: { content: "{\"ok\":true}" }, finish_reason: "stop" }] },
      "[DONE]",
    ]));
    const reply = await call(chat, fetcher);
    expect(reply.text).toBe("{\"ok\":true}");
    expect(reply.assistantMessage.reasoning_content).toBe("Thinking.");
  });

  it("reads a whole reply from a gateway that ignored streaming", async () => {
    const { fetcher } = provider(Response.json({ id: "x", choices: [{ index: 0, message: { role: "assistant", content: "{\"ok\":true}", reasoning_content: "Hm." }, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 3 } }));
    const reply = await call(chat, fetcher);
    expect(reply).toMatchObject({ text: "{\"ok\":true}", stopReason: "end" });
    expect(reply.assistantMessage.reasoning_content).toBe("Hm.");
  });

  it("does not read a closing whole-turn message twice", async () => {
    const { fetcher } = provider(sse([
      { choices: [{ index: 0, delta: { content: "{\"ok\":true}" } }] },
      { choices: [{ index: 0, message: { content: "{\"ok\":true}" }, finish_reason: "stop" }] },
      "[DONE]",
    ]));
    expect((await call(chat, fetcher)).text).toBe("{\"ok\":true}");
  });

  it("reports a reply cut off while thinking as truncated with no answer", async () => {
    const { fetcher } = provider(chatStream({ reasoning: "Long thought" }, { finish: "length" }));
    const reply = await call(chat, fetcher);
    expect(reply).toMatchObject({ text: "", stopReason: "truncated" });
  });

  it("asks for the caller's output limit", async () => {
    const { fetcher, requests } = provider(chatStream({ text: "{}" }));
    await callConnection({ baseUrl: chat.baseUrl, apiKey: "secret", protocol: "openai" }, "deepseek-v4.1-flash", turn, { fetcher, maxOutputTokens: 4096 });
    expect(requests[0].body.max_tokens).toBe(4096);
  });

  it("keeps the provider's own words from a refusal, cleaned and out of any serialised record", async () => {
    const body = { error: { message: "Upstream request failed: Model is unavailable. key sk-abcdefghijklmnop for someone@example.com" } };
    const { fetcher } = provider(new Response(JSON.stringify(body), { status: 400 }));
    const failure = await call(chat, fetcher).catch(error => error);
    expect(failure).toMatchObject({ code: "invalid_output", diagnostic: { httpStatus: 400 } });
    expect(failure.providerMessage).toBe("Upstream request failed: Model is unavailable. key [key] for [address]");
    expect(JSON.stringify(failure)).not.toContain("Upstream");
  });

  it("keeps the words of an error sent inside the stream", async () => {
    const { fetcher } = provider(sse([{ error: { message: "Provider overloaded" } }]));
    const failure = await call(chat, fetcher).catch(error => error);
    expect(failure).toMatchObject({ code: "unreachable", providerMessage: "Provider overloaded" });
  });
});

describe("provider messages", () => {
  it("reads the common error shapes and leaves out web pages", async () => {
    const { providerMessage } = await import("./failure");
    expect(providerMessage("{\"error\":\"bad model\"}")).toBe("bad model");
    expect(providerMessage({ message: "nope" })).toBe("nope");
    expect(providerMessage("{\"detail\":{\"msg\":\"missing field\"}}")).toBe("missing field");
    expect(providerMessage("<html><body>502</body></html>")).toBeUndefined();
    expect(providerMessage("word ".repeat(100))).toMatch(/^(word ){10}.*…$/);
    expect(providerMessage("token " + "A1b2".repeat(10))).toBe("token […]");
  });
});
