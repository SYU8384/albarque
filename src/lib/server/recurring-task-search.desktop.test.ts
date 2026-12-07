// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { searchRecurringTask } from "./recurring-task-search";

const mocks = vi.hoisted(() => ({ target: vi.fn(), hasKey: vi.fn(), search: vi.fn() }));
vi.mock("./local-ai", async (importOriginal) => ({ ...await importOriginal<typeof import("./local-ai")>(), localAiTarget: mocks.target }));
vi.mock("./local-web-search", async (importOriginal) => ({ ...await importOriginal<typeof import("./local-web-search")>(), hasWebSearchKey: mocks.hasKey, localWebSearch: mocks.search }));
vi.mock("./model-call", async original => ({ ...await original<object>(), callModel: (await import("./model-call/testing")).modelCalls.callModel }));
import { modelCalls } from "./model-call/testing";

const input = { query: "New calls for proposals that fit my notes in projects/grant.md", userId: "local", runId: "run-1", signal: new AbortController().signal };
const anthropic = { provider: {}, connection: { protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: "k" }, model: "claude-example" };
const openai = { provider: {}, connection: { protocol: "openai-responses", baseUrl: "https://api.openai.com/v1", apiKey: "k" }, model: "gpt-6-luna" };

beforeEach(() => {
  vi.stubEnv("ALBARQUE_DESKTOP", "1");
  modelCalls.reset();
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it("turns the task into a public search phrase first, then searches with it", async () => {
  mocks.target.mockResolvedValue(anthropic);
  mocks.hasKey.mockResolvedValue(false);
  modelCalls.reply({ text: JSON.stringify({ query: "  research grant   call 2027 " }) });
  mocks.search.mockResolvedValue({ query: "research grant call 2027", results: [{ title: "Call", url: "https://funder.example.org/call", snippet: "Open now" }] });
  await expect(searchRecurringTask(input)).resolves.toEqual([{ title: "Call", url: "https://funder.example.org/call", snippet: "Open now" }]);
  expect(modelCalls.requests[0]).toMatchObject({ automaticInference: { source: "recurring_task_search_query", key: "run-1" } });
  const sent = modelCalls.turns[0];
  expect(sent.messages[1]).toEqual({ role: "user", content: input.query });
  expect((sent.output as { name: string }).name).toBe("search_query");
  expect(mocks.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: "research grant call 2027", count: 10 }));
});

it("keeps the OpenAI search path when OpenAI is the provider and there is no search key", async () => {
  mocks.target.mockResolvedValue(openai);
  mocks.hasKey.mockResolvedValue(false);
  modelCalls.refuse(new Error("existing path ran"));
  await expect(searchRecurringTask(input)).rejects.toThrow("existing path ran");
  expect(modelCalls.requests).toHaveLength(1);
  expect(modelCalls.requests[0]).toMatchObject({ automaticInference: { source: "recurring_task_search", key: "run-1" }, webSearch: { maxResults: 10 } });
  expect(mocks.search).not.toHaveBeenCalled();
});

it("uses a saved search key even with OpenAI", async () => {
  mocks.target.mockResolvedValue(openai);
  mocks.hasKey.mockResolvedValue(true);
  modelCalls.reply({ text: "{\"query\":\"grant call\"}" });
  mocks.search.mockResolvedValue({ query: "grant call", results: [] });
  await expect(searchRecurringTask(input)).resolves.toEqual([]);
});

it("fails when the model gives no usable phrase", async () => {
  mocks.target.mockResolvedValue(anthropic);
  mocks.hasKey.mockResolvedValue(false);
  modelCalls.reply({ text: "not json" });
  await expect(searchRecurringTask(input)).rejects.toThrow("LLM_BLOCKED: invalid_output");
  expect(mocks.search).not.toHaveBeenCalled();
});
