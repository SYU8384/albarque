// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { recurringSearchMatches, searchRecurringTask } from "./recurring-task-search";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  routing: vi.fn(),
}));
vi.mock("./direct-provider", async importOriginal => ({
  ...await importOriginal<typeof import("./direct-provider")>(),
  resolveDirectConnection: mocks.resolve,
}));
vi.mock("./llm-routing", async importOriginal => ({
  ...await importOriginal<typeof import("./llm-routing")>(),
  runWithLlmRouting: mocks.routing,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const input = {
  query: "PostgreSQL documentation", userId: "owner", runId: "recurring-run-1",
  signal: new AbortController().signal,
};
const completedSearch = { type: "web_search_call", status: "completed", action: { type: "search" } };
const citedResult = {
  type: "message",
  content: [{
    type: "output_text",
    text: "Model prose with an uncited link to https://unused.example",
    annotations: [{ type: "url_citation", url: "https://www.postgresql.org/docs/", title: "PostgreSQL Documentation" }],
  }],
};

function stubProvider(output: unknown[], status = "completed") {
  mocks.resolve.mockResolvedValue({ protocol: "openai-responses", baseUrl: "https://runtime.example/selected/v2", apiKey: "test-token" });
  mocks.routing.mockImplementation(async options => {
    const result = await options.invoke({
      connection: { runtime_ref: "selected", applied_version: 2 },
      model: { model_key: "gpt-6-luna" },
    });
    if (!result.valid) throw new Error("invalid_search_output");
    return result;
  });
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    id: "provider-response", status, output,
    ...(status === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
  }), { headers: { "x-albarque-usage-id": "90aa6e92-c707-4d2c-88f3-85bb153dc87a" } }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

it("requires one metered OpenAI web search and returns only typed citations", async () => {
  const fetcher = stubProvider([completedSearch, citedResult]);
  await expect(searchRecurringTask(input)).resolves.toEqual([
    { url: "https://www.postgresql.org/docs/", title: "PostgreSQL Documentation", snippet: "" },
  ]);
  expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith("selected", 2, "gpt-6-luna");
  expect(mocks.routing).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    workflow: "chat", userId: "owner", safeToRetry: false, maxInferenceAttempts: 1,
    taskAttribution: { taskKind: "agent_background_task", taskId: input.runId },
    automaticInference: { source: "recurring_task_search", key: input.runId },
  }));
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("https://runtime.example/selected/v2/responses", expect.objectContaining({
    headers: expect.objectContaining({
      "x-albarque-owner": "owner", "x-albarque-priority": "background",
      "x-albarque-task": "agent_background_task:recurring-run-1",
    }),
    redirect: "error",
  }));
  const request = JSON.parse(fetcher.mock.calls[0][1].body);
  expect(request).toMatchObject({
    model: "gpt-6-luna", tools: [{ type: "web_search" }], tool_choice: { type: "web_search" },
    max_tool_calls: 1, store: false, max_output_tokens: 1300,
  });
  expect(request.input[1]).toEqual({ role: "user", content: input.query });
});

it("allows an empty result after a verified search", async () => {
  stubProvider([completedSearch, { type: "message", content: [{ type: "output_text", annotations: [] }] }]);
  await expect(searchRecurringTask(input)).resolves.toEqual([]);
});

it.each([
  { output: [citedResult], status: "completed" },
  { output: [completedSearch, citedResult], status: "incomplete" },
  { output: [completedSearch], status: "completed" },
])("rejects an incomplete or malformed search response", async ({ output, status }) => {
  stubProvider(output, status);
  await expect(searchRecurringTask(input)).rejects.toThrow("invalid_search_output");
});

it("does not fall back to another model protocol", async () => {
  const fetcher = stubProvider([completedSearch, citedResult]);
  mocks.resolve.mockResolvedValue({ protocol: "openai" });
  await expect(searchRecurringTask(input)).rejects.toThrow("RECURRING_SEARCH_REQUIRES_RESPONSES");
  expect(fetcher).not.toHaveBeenCalled();
});

it("canonicalizes public results and distinguishes malformed payloads from empty searches", () => {
  const hit = { title: "Example opening", url: "https://example.org/post?a=2&utm_source=alert#top", snippet: " Apply online " };
  expect(recurringSearchMatches({ results: [
    hit, { ...hit, url: "https://example.org/post?a=2" }, { ...hit, url: "http://127.0.0.1/post" },
  ] })).toEqual([{ title: hit.title, url: "https://example.org/post?a=2", snippet: "Apply online" }]);
  expect(recurringSearchMatches({ results: [] })).toEqual([]);
  expect(() => recurringSearchMatches({ pending: true })).toThrow("RECURRING_SEARCH_INVALID_RESULT");
});
