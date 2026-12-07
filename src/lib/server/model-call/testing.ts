import type { LlmSelection } from "@/lib/llm-routing";
import { replayableToolCall } from "./adapters";
import { LlmCallFailure } from "./failure";
import { LlmRoutingFailure } from "./routing";
import type { ModelCallRequest, ModelCallResult } from "./index";
import type { ModelReply, ModelSession, ModelTurn, ModelUsage } from "./types";

/**
 * The test seam for code that calls a model. Tests of a caller replace
 * `callModel` with this fake and script the model's replies; the fake runs the
 * caller's own `read` or `converse` against them and settles the way routing
 * does: a valid verdict resolves, an invalid one or a failure rejects with
 * `LLM_BLOCKED: <code>` (or `LLM_UNCERTAIN` when the call is not safe to retry).
 * Like routing, it runs the request's `beforeInference` before the first
 * turn, and the session runs it again before each later turn.
 *
 *   vi.mock("./model-call", async original => ({ ...await original<object>(),
 *     callModel: (await import("./model-call/testing")).modelCalls.callModel }));
 *   modelCalls.reply({ text: "{\"ok\":true}" });
 */
export type ScriptedReply = Partial<ModelReply> | Error | ((turn: ModelTurn, index: number) => Partial<ModelReply> | Error | Promise<Partial<ModelReply> | Error>);

export const TEST_SELECTION = {
  connection: { id: "connection-test", provider: "openai", runtime_ref: "test", applied_version: 1, health: "working", enabled: true, max_concurrency: 4 },
  model: { id: "model-test", model_key: "test-model", connection_id: "connection-test", enabled: true, capabilities: ["json", "tools"] },
  routeVersion: 1, modelRef: "test/test-model",
} as unknown as LlmSelection;

function addUsage(total: ModelUsage | undefined, next: ModelUsage): ModelUsage {
  if (!total) return { ...next };
  return { freshInputTokens: total.freshInputTokens + next.freshInputTokens, cacheReadTokens: total.cacheReadTokens + next.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens + next.cacheWriteTokens, outputTokens: total.outputTokens + next.outputTokens, reasoningTokens: total.reasoningTokens + next.reasoningTokens };
}

function completeReply(partial: Partial<ModelReply>): ModelReply {
  const text = partial.text ?? "";
  const toolCalls = partial.toolCalls ?? [];
  return {
    text, toolCalls, stopReason: partial.stopReason ?? (toolCalls.length ? "tool_use" : "end"),
    ...(partial.usage ? { usage: partial.usage } : {}), ...(partial.responseId ? { responseId: partial.responseId } : {}),
    ...(partial.searchResults ? { searchResults: partial.searchResults } : {}),
    assistantMessage: partial.assistantMessage ?? { role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls.map(replayableToolCall) } : {}) },
  };
}

export function fakeModelCalls() {
  const queue: ScriptedReply[] = [];
  const refusals: Error[] = [];
  let fallback: ScriptedReply | undefined;
  const requests: ModelCallRequest<unknown>[] = [];
  const turns: ModelTurn[] = [];
  const fake = {
    /** Every request the code under test made, in order. */
    requests,
    /** Every turn sent, across all requests. */
    turns,
    selection: TEST_SELECTION,
    /** Queues the model's next replies (or failures, as errors). */
    reply(...replies: ScriptedReply[]) { queue.push(...replies); return fake; },
    /** The reply for every turn once the queue is empty. */
    always(reply: ScriptedReply) { fallback = reply; return fake; },
    /** The next call is refused before any turn, as routing refuses one (`LLM_BLOCKED: automatic_paused`). */
    refuse(error: Error) { refusals.push(error); return fake; },
    reset() { queue.length = 0; refusals.length = 0; fallback = undefined; requests.length = 0; turns.length = 0; fake.selection = TEST_SELECTION; return fake; },
    async callModel<T>(request: ModelCallRequest<T>): Promise<ModelCallResult<T>> {
      requests.push(request as ModelCallRequest<unknown>);
      const refusal = refusals.shift();
      if (refusal) throw refusal;
      await request.beforeInference?.();
      let total: ModelUsage | undefined, complete = true, sends = 0;
      const session: ModelSession = {
        selection: fake.selection,
        async send(turn) {
          if (sends++ > 0) await request.beforeInference?.();
          turns.push(turn);
          const next = queue.shift() ?? fallback;
          if (next === undefined) throw new Error("fakeModelCalls: no reply scripted for this turn");
          const scripted = typeof next === "function" ? await next(turn, turns.length - 1) : next;
          if (scripted instanceof Error) throw scripted;
          const reply = completeReply(scripted);
          session.record(reply.usage);
          return reply;
        },
        usage: () => complete ? total : undefined,
        record(usage) { if (usage) total = addUsage(total, usage); else complete = false; },
      };
      let verdict;
      try {
        verdict = request.converse
          ? await request.converse(session)
          : await request.read(await session.send({ messages: request.messages, tools: request.tools, output: request.output, webSearch: request.webSearch }), session);
      } catch (error) {
        const failure = error instanceof LlmCallFailure ? error : new LlmCallFailure("unreachable", true);
        const uncertain = failure.uncertain && !failure.beforeInference && !request.safeToRetry;
        throw new LlmRoutingFailure(`${uncertain ? "LLM_UNCERTAIN" : "LLM_BLOCKED"}: ${failure.code}`);
      }
      if (!verdict.valid) {
        throw new LlmRoutingFailure(`${request.safeToRetry ? "LLM_BLOCKED" : "LLM_UNCERTAIN"}: ${verdict.validationFailure ?? "invalid_output"}`, verdict.value);
      }
      return { value: verdict.value, selection: fake.selection };
    },
  };
  return fake;
}

/** One fake shared by a test file and its mocked module; reset it before each test. */
export const modelCalls = fakeModelCalls();

/* Provider wire fakes, for tests that run the real adapters against a fake fetch. */

/** A server-sent event stream of these events. */
export function sseResponse(events: unknown[], init: ResponseInit = {}) {
  return new Response(events.map(event => "data: " + (typeof event === "string" ? event : JSON.stringify(event)) + "\n\n").join(""),
    { ...init, headers: { "content-type": "text/event-stream", ...init.headers } });
}

type AnthropicBlock = Record<string, unknown> & { type: string };
/** An Anthropic Messages stream that delivers these content blocks, then stops for `stop`. */
export function anthropicStream(blocks: AnthropicBlock[], options: { stop?: string; usage?: Record<string, number>; id?: string } = {}, init?: ResponseInit) {
  const { output_tokens: outputTokens = 5, ...startUsage } = options.usage ?? {};
  const events: unknown[] = [{ type: "message_start", message: { id: options.id ?? "msg_test", usage: { input_tokens: 10, output_tokens: 1, ...startUsage } } }];
  blocks.forEach((block, index) => {
    if (block.type === "text") {
      events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
      events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
      for (const citation of (block.citations as unknown[] | undefined) ?? []) events.push({ type: "content_block_delta", index, delta: { type: "citations_delta", citation } });
    } else if (block.type === "tool_use") {
      events.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
      events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input ?? {}) } });
    } else if (block.type === "thinking") {
      events.push({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } });
      events.push({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: block.thinking } });
      events.push({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: block.signature } });
    } else {
      events.push({ type: "content_block_start", index, content_block: block });
    }
    events.push({ type: "content_block_stop", index });
  });
  events.push({ type: "message_delta", delta: { stop_reason: options.stop ?? "end_turn" }, usage: { output_tokens: outputTokens } });
  events.push({ type: "message_stop" });
  return sseResponse(events, init);
}

/** An OpenAI chat completions stream with this text (or tool calls), finishing for `finish`. */
export function chatStream(content: { text?: string; toolCalls?: Array<{ id: string; name: string; arguments: string }>; reasoning?: string },
  options: { finish?: string; usage?: Record<string, unknown>; id?: string } = {}, init?: ResponseInit) {
  const events: unknown[] = [];
  if (content.reasoning) events.push({ id: options.id ?? "chatcmpl_test", choices: [{ index: 0, delta: { reasoning_content: content.reasoning } }] });
  if (content.text) events.push({ id: options.id ?? "chatcmpl_test", choices: [{ index: 0, delta: { content: content.text } }] });
  (content.toolCalls ?? []).forEach((call, index) => events.push({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: call.id, function: { name: call.name, arguments: call.arguments } }] } }] }));
  events.push({ choices: [{ index: 0, delta: {}, finish_reason: options.finish ?? (content.toolCalls?.length ? "tool_calls" : "stop") }] });
  events.push({ choices: [], usage: options.usage ?? { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  events.push("[DONE]");
  return sseResponse(events, init);
}
