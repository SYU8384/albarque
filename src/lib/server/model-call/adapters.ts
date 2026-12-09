import { LlmCallFailure } from "./failure";
import type { ModelEffort, ModelMessage, ModelReply, ModelStopReason, ModelToolCall, ModelTurn, ModelUsage, ModelJsonSchema, SearchHit } from "./types";

/**
 * The private adapters behind model-call.ts, one per wire format, all with
 * one contract: a request in, a ModelReply out. The fetcher they get already
 * retries and maps every non-2xx reply and network error to a failure
 * (transport.ts), so an adapter only reads a successful body and throws
 * LlmCallFailure("invalid_output") for one it cannot read.
 */
export type Protocol = "openai" | "anthropic" | "openai-responses";
export type ResolvedConnection = { baseUrl: string; apiKey: string; protocol: Protocol; maxTokens?: number; authorization?: string };
export type AdapterRequest = {
  connection: ResolvedConnection;
  model: string;
  turn: ModelTurn;
  effort: ModelEffort;
  /** A cap below the connection's own output limit. */
  maxOutputTokens?: number;
  /** Albarque routing headers for the hosted broker: owner, task and priority. */
  headers: Record<string, string>;
  signal: AbortSignal;
};
export type ModelAdapter = (request: AdapterRequest, fetcher: typeof fetch) => Promise<ModelReply>;

/** A gateway may name the maker first, as in "anthropic/claude-x". */
export function isClaudeModel(model: string) {
  return /(^|\/)claude-/i.test(model);
}

/** Whether the provider's own web search can serve this model. */
export function modelCanSearchWeb(protocol: Protocol | undefined, model: string) {
  return protocol === "openai-responses" || (protocol === "anthropic" && isClaudeModel(model));
}

/** Room for thinking, which newer Claude models do by default, as well as the answer. */
const CLAUDE_MAX_TOKENS = 16_384;
const MAX_BODY_BYTES = 4_000_000;

function outputLimit(request: AdapterRequest) {
  const own = request.connection.maxTokens;
  if (request.maxOutputTokens === undefined) return own;
  return Math.min(own ?? request.maxOutputTokens, request.maxOutputTokens);
}

const invalid = () => new LlmCallFailure("invalid_output", true);
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** OpenAI-style counts (chat completions and Responses): cached and written tokens are part of the input. */
export function openAiUsage(raw: unknown): ModelUsage | undefined {
  const usage = object(raw);
  const input = count(usage.prompt_tokens ?? usage.input_tokens), output = count(usage.completion_tokens ?? usage.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  const details = object(usage.prompt_tokens_details ?? usage.input_tokens_details);
  const outDetails = object(usage.completion_tokens_details ?? usage.output_tokens_details);
  // DeepSeek reports cache hits at the top level.
  const cacheRead = Math.min(count(details.cached_tokens) ?? count(usage.prompt_cache_hit_tokens) ?? 0, input);
  const cacheWrite = Math.min(count(details.cache_write_tokens) ?? 0, input - cacheRead);
  const long = count(object(details.cache_write_tokens_details).ttl_12h_tokens);
  return {
    freshInputTokens: input - cacheRead - cacheWrite, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite,
    ...(long !== undefined ? { cacheWrite12hTokens: Math.min(long, cacheWrite) } : {}),
    outputTokens: output, reasoningTokens: Math.min(count(outDetails.reasoning_tokens) ?? 0, output),
  };
}

async function readSse(response: Response, onData: (data: string) => boolean | void) {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let pending = "", bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return;
      bytes += part.value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw invalid();
      pending += decoder.decode(part.value, { stream: true });
      const lines = pending.split("\n"); pending = lines.pop()!;
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data && onData(data) === true) return;
      }
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

async function readJson(response: Response) {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let raw = "", size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) throw invalid();
      raw += decoder.decode(part.value, { stream: true });
    }
    raw += decoder.decode();
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  try { return JSON.parse(raw); } catch { throw invalid(); }
}

function checkedCalls(calls: Map<number, ModelToolCall>) {
  const list = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call);
  if (list.some(call => !call.id || !call.function.name)) throw invalid();
  return list;
}

function assistantMessage(text: string, toolCalls: ModelToolCall[], extra: Partial<ModelMessage> = {}): ModelMessage {
  return { role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls.map(replayableToolCall) } : {}), ...extra };
}

/** Arguments as an object, or undefined when the model sent something else. */
export function parseToolArguments(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}
/** A call to send back as history: providers reject arguments that aren't a JSON object. */
export function replayableToolCall(call: ModelToolCall): ModelToolCall {
  return parseToolArguments(call.function.arguments) ? call : { ...call, function: { ...call.function, arguments: "{}" } };
}

function bearerHeaders(request: AdapterRequest) {
  return { "content-type": "application/json", Authorization: "Bearer " + request.connection.apiKey, ...request.headers };
}

/* ---------- OpenAI chat completions ---------- */

const chatStops: Record<string, ModelStopReason> = { stop: "end", length: "truncated", tool_calls: "tool_use", function_call: "tool_use", content_filter: "refused" };

/**
 * The task's reasoning level, for the two first-party servers of this format
 * that take one. Others get nothing, since a gateway may refuse an unknown
 * field. Gemini thinks at the level asked. DeepSeek thinks by default, so a
 * low-effort task such as triage turns thinking off and saves its tokens.
 */
export function chatCompletionsEffort(request: Pick<AdapterRequest, "connection" | "effort">): Record<string, unknown> {
  const host = hostOf(request.connection.baseUrl);
  if (host === "generativelanguage.googleapis.com") return { reasoning_effort: request.effort };
  if (host === "api.deepseek.com" && request.effort === "low") return { thinking: { type: "disabled" } };
  return {};
}
function hostOf(url: string) {
  try { return new URL(url).host; } catch { return ""; }
}

export const chatCompletionsAdapter: ModelAdapter = async (request, fetcher) => {
  const { turn } = request;
  if (turn.webSearch) throw new LlmCallFailure("invalid_output", false, true);
  const claude = isClaudeModel(request.model);
  const limit = outputLimit(request);
  const output = turn.output ?? "json";
  const response = await fetcher(request.connection.baseUrl + "/chat/completions", {
    method: "POST", headers: bearerHeaders(request),
    body: JSON.stringify({
      ...(request.connection.baseUrl === "https://openrouter.ai/api/v1" ? {provider: {data_collection: "deny"}} : {}),
      model: request.model, store: false, stream: true, stream_options: { include_usage: true },
      messages: turn.messages.map(({ role, content, tool_calls, tool_call_id, reasoning_content }) =>
        ({ role, content, ...(tool_calls ? { tool_calls } : {}), ...(tool_call_id ? { tool_call_id } : {}), ...(reasoning_content ? { reasoning_content } : {}) })),
      // Current Claude models, also behind an OpenAI-format gateway, reject sampling parameters.
      ...(claude ? {} : { temperature: 0.3 }),
      ...(claude ? { max_tokens: Math.max(limit ?? 0, CLAUDE_MAX_TOKENS) } : limit ? { max_tokens: limit } : {}),
      ...chatCompletionsEffort(request),
      ...(turn.tools?.length ? { tools: turn.tools, tool_choice: "auto" }
        : output === "text" ? {}
        : { response_format: output === "json" ? { type: "json_object" } : { type: "json_schema", json_schema: { ...output, strict: true } } }),
    }),
    signal: request.signal, cache: "no-store", redirect: "error",
  });
  let text = "", reasoning = "", id: string | undefined, rawUsage: unknown, finish: string | undefined, done = false;
  const calls = new Map<number, ModelToolCall>();
  const readChunk = (chunk: Record<string, any>) => {
    if (chunk.error) throw new LlmCallFailure("unreachable", true).withProviderMessage(chunk.error);
    if (typeof chunk.id === "string") id = chunk.id;
    if (chunk.usage) rawUsage = chunk.usage;
    for (const choice of chunk.choices ?? []) {
      if (choice.index !== undefined && choice.index !== 0) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      // A stream sends `delta`. A gateway that ignored `stream` sends the whole turn as `message`,
      // which counts only when nothing streamed before it, so a closing summary is not read twice.
      const whole = !choice.delta && choice.message;
      if (whole && (text || reasoning || calls.size)) continue;
      const part = choice.delta ?? choice.message ?? {};
      if (typeof part.content === "string") text += part.content;
      // DeepSeek and vLLM name the thinking `reasoning_content`; OpenRouter and newer gateways name it `reasoning`.
      const thought = typeof part.reasoning_content === "string" ? part.reasoning_content : typeof part.reasoning === "string" ? part.reasoning : undefined;
      if (thought) reasoning += thought;
      for (const [position, call] of (part.tool_calls ?? []).entries()) {
        const index = call.index ?? position;
        if (!Number.isInteger(index) || index < 0 || index > 15) throw invalid();
        const current = calls.get(index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.function.name += call.function.name;
        if (call.function?.arguments) current.function.arguments += call.function.arguments;
        calls.set(index, current);
      }
    }
  };
  if (/application\/json/i.test(response.headers.get("content-type") ?? "")) {
    readChunk(await readJson(response));
    done = true;
  } else {
    await readSse(response, data => {
      if (data === "[DONE]") { done = true; return true; }
      readChunk(JSON.parse(data));
    });
  }
  if (!done || !finish) throw new LlmCallFailure("unreachable", true);
  const toolCalls = checkedCalls(calls);
  const stopReason = chatStops[finish] === "end" && toolCalls.length ? "tool_use" : chatStops[finish] ?? "other";
  const usage = openAiUsage(rawUsage);
  return { text, toolCalls, stopReason, ...(usage ? { usage } : {}), ...(id ? { responseId: id } : {}),
    assistantMessage: assistantMessage(text, toolCalls, reasoning ? { reasoning_content: reasoning } : {}) };
};

/* ---------- OpenAI Responses ---------- */

/** Reads the cited pages of a Responses `web_search` turn, each with the line that cited it. */
function responsesSearchResults(output: Array<Record<string, unknown>>): SearchHit[] | undefined {
  const searched = output.some(item => item.type === "web_search_call"
    && item.status === "completed" && (item.action as { type?: string } | undefined)?.type === "search");
  if (!searched) return undefined;
  const results: SearchHit[] = [];
  let hasCitations = false;
  for (const item of output) {
    if (item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part?.type !== "output_text" || !Array.isArray(part.annotations)) continue;
      hasCitations = true;
      for (const citation of part.annotations) {
        if (citation?.type !== "url_citation") continue;
        if (typeof citation.url !== "string" || typeof citation.title !== "string") return undefined;
        // Capture only the cited line, so unavailable pages can still use attributable search evidence.
        let snippet = "";
        if (typeof part.text === "string" && Number.isInteger(citation.start_index) && citation.start_index >= 0 && citation.start_index < part.text.length) {
          const start = part.text.lastIndexOf("\n", citation.start_index) + 1;
          snippet = part.text.slice(start, citation.start_index).trim();
        }
        results.push({ url: citation.url, title: citation.title, snippet });
      }
    }
  }
  return hasCitations ? results : undefined;
}

export const responsesAdapter: ModelAdapter = async (request, fetcher) => {
  const { turn } = request;
  const items: Record<string, unknown>[] = [];
  for (const message of turn.messages) {
    if (message.role === "assistant" && message.replay?.format === "responses") { items.push(...message.replay.items); continue; }
    if (message.role === "tool") { items.push({ type: "function_call_output", call_id: message.tool_call_id, output: message.content }); continue; }
    if (message.content) {
      const content = typeof message.content === "string" ? message.content : message.content.map(part => {
        if (part.type === "text") return { type: "input_text", text: part.text };
        if (part.type === "image_url") { const image = part.image_url as { url: string; detail?: string }; return { type: "input_image", image_url: image.url, ...(image.detail ? { detail: image.detail } : {}) }; }
        throw new LlmCallFailure("invalid_output", false, true);
      });
      items.push({ role: message.role, content });
    }
    for (const call of message.tool_calls ?? []) items.push({ type: "function_call", call_id: call.id, name: call.function.name, arguments: call.function.arguments });
  }
  const output = turn.output ?? "json";
  const toolOptions = turn.webSearch
    ? { tools: [{ type: "web_search" }], tool_choice: { type: "web_search" }, max_tool_calls: 1 }
    : turn.tools?.length
      ? { tools: turn.tools.map(tool => ({ type: "function", ...tool.function, strict: false })), tool_choice: "auto" }
      : output === "text" ? {}
      : { text: { format: output === "json" ? { type: "json_object" } : { type: "json_schema", ...output, strict: true } } };
  const response = await fetcher(request.connection.baseUrl + "/responses", {
    method: "POST", headers: bearerHeaders(request),
    body: JSON.stringify({ model: request.model, input: items, store: false, stream: false,
      include: turn.webSearch ? [] : ["reasoning.encrypted_content"], reasoning: { effort: request.effort },
      max_output_tokens: turn.webSearch ? 1300 : (outputLimit(request) ?? 16384), ...toolOptions }),
    signal: request.signal, cache: "no-store", redirect: "error",
  });
  const value = await readJson(response);
  if (!["completed", "incomplete"].includes(value.status) || !Array.isArray(value.output)) throw new LlmCallFailure("unreachable", true);
  const reason = value.incomplete_details?.reason;
  const toolCalls: ModelToolCall[] = value.output.filter((item: Record<string, unknown>) => item.type === "function_call")
    .map((item: { call_id: string; name: string; arguments: string }) => ({ id: item.call_id, type: "function" as const, function: { name: item.name, arguments: item.arguments } }));
  if (toolCalls.some(call => !call.id || !call.function.name || typeof call.function.arguments !== "string")) throw invalid();
  const text = value.output.filter((item: Record<string, unknown>) => item.type === "message")
    .flatMap((item: { content?: { type: string; text?: string }[] }) => item.content ?? [])
    .filter((part: { type: string }) => part.type === "output_text").map((part: { text: string }) => part.text).join("");
  const stopReason: ModelStopReason = value.status === "completed" ? (toolCalls.length ? "tool_use" : "end")
    : reason === "max_output_tokens" ? "truncated" : reason === "content_filter" ? "refused" : "other";
  const usage = openAiUsage(value.usage);
  const searchResults = turn.webSearch && stopReason === "end" ? responsesSearchResults(value.output) : undefined;
  return { text, toolCalls, stopReason, ...(usage ? { usage } : {}), ...(typeof value.id === "string" ? { responseId: value.id } : {}),
    ...(searchResults ? { searchResults } : {}),
    assistantMessage: assistantMessage(text, toolCalls, { replay: { format: "responses", items: value.output } }) };
};

/* ---------- Anthropic Messages ---------- */

type Block = { type: string; [key: string]: unknown };
function contentBlocks(content: ModelMessage["content"]): Block[] {
  if (!content) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.map(part => {
    if (part.type === "text" && typeof part.text === "string") return { type: "text", text: part.text };
    const image = part.image_url as { url?: unknown } | undefined;
    if (part.type === "image_url" && typeof image?.url === "string") {
      const data = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.url);
      return { type: "image", source: data ? { type: "base64", media_type: data[1], data: data[2] } : { type: "url", url: image.url } };
    }
    throw new LlmCallFailure("invalid_output", false, true);
  });
}
function anthropicMessages(input: ModelMessage[]) {
  const output: Array<{ role: "user" | "assistant"; content: Block[] }> = [];
  for (const message of input.filter(m => m.role !== "system")) {
    const role = message.role === "assistant" ? "assistant" : "user";
    const content: Block[] = message.role === "assistant" && message.replay?.format === "anthropic" ? message.replay.items as Block[]
      : message.role === "tool" ? [{ type: "tool_result", tool_use_id: message.tool_call_id, content: message.content ?? "" }]
      : [...contentBlocks(message.content),
         ...(message.tool_calls ?? []).map(call => ({ type: "tool_use", id: call.id, name: call.function.name, input: parseToolArguments(call.function.arguments) ?? {} }))];
    if (output.at(-1)?.role === role) output.at(-1)!.content.push(...content);
    else output.push({ role, content });
  }
  return output;
}
/** Opus 4.5, Sonnet 4.6, Haiku 5.5 and later, and every Fable and Mythos. Older models reject an effort. */
function takesEffort(model: string) {
  const match = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(model);
  if (!match) return false;
  const family = match[1].toLowerCase(), version = Number(match[2]) + Number(match[3] ?? 0) / 100;
  if (family === "fable" || family === "mythos") return true;
  return version >= (family === "opus" ? 4.05 : family === "sonnet" ? 4.06 : 5.05);
}
/** MiniMax M3.1 Flash defaults to maximum effort, and its thinking shares the JSON answer's budget. */
const minimaxFlash = (model: string) => /^MiniMax-M3\.1-Flash(?:-Preview)?$/i.test(model);

const UNSUPPORTED_SCHEMA_KEYS = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems", "uniqueItems", "pattern", "minProperties", "maxProperties"]);
/**
 * The schema in the subset Claude's structured outputs accept: number, string
 * and array-size limits are left out (callers validate the answer anyway), and
 * every object closes with additionalProperties:false. Undefined when the
 * schema needs something that subset cannot express.
 */
export function anthropicJsonSchema(schema: unknown): Record<string, unknown> | undefined {
  let supported = true;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;
      if (key === "minItems" && typeof value === "number" && value > 1) continue;
      if (key === "$ref" || key === "patternProperties" || (key === "additionalProperties" && value !== false)) supported = false;
      // Property names are data, not keywords.
      result[key] = key === "properties" && value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, walk(child)]))
        : walk(value);
    }
    const type = result.type;
    if ((type === "object" || (Array.isArray(type) && type.includes("object"))) && result.additionalProperties === undefined) result.additionalProperties = false;
    return result;
  };
  const converted = walk(schema) as Record<string, unknown>;
  return supported ? converted : undefined;
}
function schemaInstruction(schema: ModelJsonSchema) {
  return "Reply with one JSON object only, with no prose or code fences around it. It must match this JSON Schema: " + JSON.stringify(schema.schema);
}

const anthropicStops: Record<string, ModelStopReason> = { end_turn: "end", stop_sequence: "end", tool_use: "tool_use", max_tokens: "truncated", model_context_window_exceeded: "truncated", refusal: "refused" };

export const anthropicAdapter: ModelAdapter = async (request, fetcher) => {
  const { turn, model } = request;
  const claude = isClaudeModel(model);
  if (turn.webSearch && !claude) throw new LlmCallFailure("invalid_output", false, true);
  // Effort, caching and native structured output go only to Anthropic itself:
  // gateways and other servers of this format (MiniMax) may refuse them.
  const firstParty = request.connection.baseUrl.startsWith("https://api.anthropic.com/");
  const output = turn.output ?? "json";
  const schema = !turn.tools?.length && typeof output === "object" ? output : undefined;
  const nativeSchema = schema && firstParty && claude ? anthropicJsonSchema(schema.schema) : undefined;
  const limit = outputLimit(request);
  const outputConfig = {
    ...(firstParty && takesEffort(model) && !turn.webSearch ? { effort: request.effort } : {}),
    ...(minimaxFlash(model) ? { effort: "medium" } : {}),
    ...(nativeSchema ? { format: { type: "json_schema", schema: nativeSchema } } : {}),
  };
  const system = [
    ...turn.messages.filter(m => m.role === "system").map(m => typeof m.content === "string" ? m.content : contentBlocks(m.content).map(b => b.text ?? "").join("")),
    // Without native structured output, the schema goes in the instructions and the caller validates the answer.
    ...(schema && !nativeSchema ? [schemaInstruction(schema)] : []),
  ];
  const response = await fetcher(request.connection.baseUrl + "/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": request.connection.apiKey, "anthropic-version": "2023-06-01",
      ...(request.connection.authorization ? { Authorization: request.connection.authorization } : {}), ...request.headers },
    body: JSON.stringify({
      model, stream: true,
      max_tokens: turn.webSearch ? 2048 : claude ? Math.max(limit ?? 0, CLAUDE_MAX_TOKENS) : limit ?? 8192,
      // Current Claude models reject sampling parameters with a 400; other models in this format still take one.
      ...(claude ? {} : { temperature: 0.3 }),
      ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
      // A tool loop sends the same prefix again at every step, so cache it.
      ...(firstParty && turn.tools?.length ? { cache_control: { type: "ephemeral" } } : {}),
      ...(system.length ? { system: system.join("\n") } : {}),
      messages: anthropicMessages(turn.messages),
      // The basic search tool runs on every Claude model that has web search and costs one search.
      ...(turn.webSearch ? { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }] }
        : turn.tools?.length ? { tools: turn.tools.map(t => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })), tool_choice: { type: "auto" } }
        : {}),
    }),
    signal: request.signal, cache: "no-store", redirect: "error",
  });
  let text = "", id: string | undefined, stop: string | undefined, completed = false;
  let usage: Record<string, unknown> = {};
  const calls = new Map<number, ModelToolCall>();
  const blocks = new Map<number, Block>();
  await readSse(response, data => {
    const chunk = JSON.parse(data);
    if (chunk.type === "error") throw new LlmCallFailure("unreachable", true);
    if (chunk.type === "message_start") { id = chunk.message?.id; usage = { ...chunk.message?.usage }; }
    if (chunk.type === "content_block_start") {
      if (!Number.isInteger(chunk.index) || chunk.index < 0 || chunk.index > 100) throw invalid();
      blocks.set(chunk.index, { ...chunk.content_block });
      if (chunk.content_block?.type === "tool_use") {
        if (chunk.index > 15) throw invalid();
        calls.set(chunk.index, { id: chunk.content_block.id, type: "function", function: { name: chunk.content_block.name, arguments: "" } });
      }
    }
    if (chunk.type === "content_block_delta") {
      const block = blocks.get(chunk.index);
      if (chunk.delta?.type === "thinking_delta" && block) block.thinking = String(block.thinking ?? "") + (chunk.delta.thinking ?? "");
      if (chunk.delta?.type === "signature_delta" && block) block.signature = String(block.signature ?? "") + (chunk.delta.signature ?? "");
      if (chunk.delta?.type === "citations_delta" && block) block.citations = [...(Array.isArray(block.citations) ? block.citations : []), chunk.delta.citation];
      if (chunk.delta?.type === "text_delta") { text += chunk.delta.text ?? ""; if (block) block.text = String(block.text ?? "") + (chunk.delta.text ?? ""); }
      if (chunk.delta?.type === "input_json_delta") {
        const call = calls.get(chunk.index);
        if (call) call.function.arguments += chunk.delta.partial_json ?? "";
        else if (block?.type !== "server_tool_use") throw invalid();
      }
    }
    if (chunk.type === "message_delta") {
      if (typeof chunk.delta?.stop_reason === "string") stop = chunk.delta.stop_reason;
      usage = { ...usage, ...chunk.usage };
    }
    if (chunk.type === "message_stop") { completed = true; return true; }
  });
  if (!completed) throw new LlmCallFailure("unreachable", true);
  const toolCalls = checkedCalls(new Map([...calls].map(([index, call]) => [index, { ...call, function: { ...call.function, arguments: call.function.arguments || "{}" } }])));
  const replay = [...blocks.entries()].sort((a, b) => a[0] - b[0])
    .map(([index, block]) => block.type === "tool_use" ? { ...block, input: parseToolArguments(calls.get(index)?.function.arguments ?? "") ?? {} } : block);
  // Anthropic reports fresh input apart from cache reads and writes.
  const counts = [usage.input_tokens, usage.cache_read_input_tokens ?? 0, usage.cache_creation_input_tokens ?? 0, usage.output_tokens].map(count);
  const modelUsage: ModelUsage | undefined = counts.every(n => n !== undefined)
    ? { freshInputTokens: counts[0]!, cacheReadTokens: counts[1]!, cacheWriteTokens: counts[2]!, outputTokens: counts[3]!, reasoningTokens: 0 }
    : undefined;
  const stopReason: ModelStopReason = anthropicStops[stop ?? ""] ?? "other";
  let searchResults: SearchHit[] | undefined;
  if (turn.webSearch) searchResults = anthropicSearchResults(replay, turn.webSearch.maxResults);
  return { text, toolCalls, stopReason, ...(modelUsage ? { usage: modelUsage } : {}), ...(id ? { responseId: id } : {}),
    ...(searchResults ? { searchResults } : {}),
    assistantMessage: assistantMessage(text, toolCalls, { replay: { format: "anthropic", items: replay } }) };
};

/** The pages of a server web search, each with the text Claude cited from it. */
function anthropicSearchResults(content: Block[], maxResults: number): SearchHit[] | undefined {
  const hits: SearchHit[] = [];
  const snippets = new Map<string, string>();
  let searched = false;
  for (const block of content) {
    if (block.type === "web_search_tool_result") {
      searched = true;
      // A failed search is an error object here, not a list, and not an HTTP error.
      if (!Array.isArray(block.content)) throw new LlmCallFailure("unreachable", true);
      for (const result of block.content as Array<Record<string, unknown>>) {
        if (result.type === "web_search_result" && typeof result.url === "string") hits.push({ title: String(result.title ?? ""), url: result.url, snippet: "" });
      }
    }
    if (block.type === "text" && Array.isArray(block.citations)) {
      for (const citation of block.citations as Array<Record<string, unknown>>) {
        if (typeof citation?.url === "string" && typeof citation.cited_text === "string" && !snippets.has(citation.url)) snippets.set(citation.url, citation.cited_text);
      }
    }
  }
  if (!searched) return undefined;
  return hits.slice(0, maxResults).map(hit => ({ ...hit, snippet: snippets.get(hit.url) ?? "" }));
}

export const ADAPTERS: Record<Protocol, ModelAdapter> = {
  "openai": chatCompletionsAdapter,
  "openai-responses": responsesAdapter,
  "anthropic": anthropicAdapter,
};
