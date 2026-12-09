// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { LocalAiError, testLocalAiConfig } from "./local-ai";
import { failureForStatus, LlmCallFailure, type ModelReply } from "./model-call";

/** How the Settings check names what went wrong. */
const config = { provider: "opencode-go", baseUrl: "https://gateway.test/v1", apiKey: "k", model: "deepseek-v4.1-flash", protocol: "openai" as const };
const reply = (partial: Partial<ModelReply>): ModelReply => ({ text: "", toolCalls: [], stopReason: "end", assistantMessage: { role: "assistant", content: null }, ...partial });
const check = (outcome: ModelReply | Error) => testLocalAiConfig(config, vi.fn(async () => { if (outcome instanceof Error) throw outcome; return outcome; }));
const failed = (outcome: ModelReply | Error) => check(outcome).then(() => undefined, (error: LocalAiError) => error);

describe("checking a provider before saving it", () => {
  it("passes with an answer, and gives the model room to think first", async () => {
    const call = vi.fn(async () => reply({ text: "{\"ok\":true}" }));
    await testLocalAiConfig(config, call);
    expect(call.mock.calls[0]).toEqual([expect.anything(), "deepseek-v4.1-flash", expect.anything(), { maxOutputTokens: 4096 }]);
  });

  it("says when the model thought until it ran out of room", async () => {
    expect(await failed(reply({ stopReason: "truncated", assistantMessage: { role: "assistant", content: null, reasoning_content: "…" } }))).toMatchObject({ code: "thinking_limit" });
    expect(await failed(reply({ stopReason: "truncated", usage: { freshInputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 9, reasoningTokens: 9 } }))).toMatchObject({ code: "thinking_limit" });
  });

  it("says when the answer was empty", async () => {
    expect(await failed(reply({}))).toMatchObject({ code: "no_answer" });
    expect(await failed(reply({ stopReason: "truncated" }))).toMatchObject({ code: "no_answer" });
  });

  it("passes on what the provider said when it refused the request", async () => {
    const refusal = failureForStatus(400).withProviderMessage({ error: { message: "Model is unavailable." } });
    expect(await failed(refusal)).toMatchObject({ code: "request_refused", detail: { message: "Model is unavailable.", httpStatus: 400 } });
    expect(await failed(failureForStatus(404))).toMatchObject({ code: "request_refused", detail: { httpStatus: 404 } });
  });

  it("keeps the key, balance and rate codes, and names an unreadable reply", async () => {
    expect(await failed(failureForStatus(401))).toMatchObject({ code: "authentication_failed" });
    expect(await failed(failureForStatus(402))).toMatchObject({ code: "insufficient_balance" });
    expect(await failed(new LlmCallFailure("invalid_output", true))).toMatchObject({ code: "unreadable_reply" });
    expect(await failed(new LlmCallFailure("unreachable", true).withProviderMessage("overloaded"))).toMatchObject({ code: "unreachable", detail: { message: "overloaded" } });
    expect(await failed(new Error("boom"))).toMatchObject({ code: "unreachable" });
  });
});
