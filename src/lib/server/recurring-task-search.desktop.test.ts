// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { searchRecurringTask } from "./recurring-task-search";

const mocks = vi.hoisted(() => ({ target: vi.fn(), hasKey: vi.fn(), search: vi.fn(), resolve: vi.fn(), call: vi.fn(), routing: vi.fn() }));
vi.mock("./local-ai", async (importOriginal) => ({ ...await importOriginal<typeof import("./local-ai")>(), localAiTarget: mocks.target }));
vi.mock("./local-web-search", async (importOriginal) => ({ ...await importOriginal<typeof import("./local-web-search")>(), hasWebSearchKey: mocks.hasKey, localWebSearch: mocks.search }));
vi.mock("./direct-provider", async (importOriginal) => ({ ...await importOriginal<typeof import("./direct-provider")>(), resolveDirectConnection: mocks.resolve, callDirectModel: mocks.call }));
vi.mock("./llm-routing", async (importOriginal) => ({ ...await importOriginal<typeof import("./llm-routing")>(), runWithLlmRouting: mocks.routing }));

const input = { query: "New calls for proposals that fit my notes in projects/grant.md", userId: "local", runId: "run-1", signal: new AbortController().signal };
const anthropic = { provider: {}, connection: { protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: "k" }, model: "claude-example" };
const openai = { provider: {}, connection: { protocol: "openai-responses", baseUrl: "https://api.openai.com/v1", apiKey: "k" }, model: "gpt-6-luna" };

beforeEach(() => {
  vi.stubEnv("ALBARQUE_DESKTOP", "1");
  mocks.resolve.mockResolvedValue(anthropic.connection);
  mocks.routing.mockImplementation(async (options) => options.invoke({ connection: { runtime_ref: "local-ai", applied_version: 1 }, model: { model_key: "claude-example" } }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it("turns the task into a public search phrase first, then searches with it", async () => {
  mocks.target.mockResolvedValue(anthropic);
  mocks.hasKey.mockResolvedValue(false);
  mocks.call.mockResolvedValue({ id: "r1", text: JSON.stringify({ query: "  research grant   call 2027 " }), usage: { prompt_tokens: 10, completion_tokens: 4 } });
  mocks.search.mockResolvedValue({ query: "research grant call 2027", results: [{ title: "Call", url: "https://funder.example.org/call", snippet: "Open now" }] });
  await expect(searchRecurringTask(input)).resolves.toEqual([{ title: "Call", url: "https://funder.example.org/call", snippet: "Open now" }]);
  expect(mocks.routing).toHaveBeenCalledWith(expect.objectContaining({ automaticInference: { source: "recurring_task_search_query", key: "run-1" } }));
  const sent = mocks.call.mock.calls[0][0];
  expect(sent.messages[1]).toEqual({ role: "user", content: input.query });
  expect(sent.jsonSchema.name).toBe("search_query");
  expect(mocks.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: "research grant call 2027", count: 10 }));
});

it("keeps the OpenAI search path when OpenAI is the provider and there is no search key", async () => {
  mocks.target.mockResolvedValue(openai);
  mocks.hasKey.mockResolvedValue(false);
  mocks.routing.mockRejectedValue(new Error("existing path ran"));
  await expect(searchRecurringTask(input)).rejects.toThrow("existing path ran");
  expect(mocks.routing).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ automaticInference: { source: "recurring_task_search", key: "run-1" } }));
  expect(mocks.search).not.toHaveBeenCalled();
});

it("uses a saved search key even with OpenAI", async () => {
  mocks.target.mockResolvedValue(openai);
  mocks.hasKey.mockResolvedValue(true);
  mocks.call.mockResolvedValue({ id: "r1", text: "{\"query\":\"grant call\"}" });
  mocks.search.mockResolvedValue({ query: "grant call", results: [] });
  await expect(searchRecurringTask(input)).resolves.toEqual([]);
});

it("fails when the model gives no usable phrase", async () => {
  mocks.target.mockResolvedValue(anthropic);
  mocks.hasKey.mockResolvedValue(false);
  mocks.call.mockResolvedValue({ id: "r1", text: "not json" });
  await expect(searchRecurringTask(input)).rejects.toThrow("RECURRING_SEARCH_INVALID_RESULT");
  expect(mocks.search).not.toHaveBeenCalled();
});
