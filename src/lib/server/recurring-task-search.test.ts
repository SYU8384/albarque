// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { recurringSearchMatches, searchRecurringTask } from "./recurring-task-search";

vi.mock("./model-call", async original => ({ ...await original<object>(), callModel: (await import("./model-call/testing")).modelCalls.callModel }));
import { modelCalls } from "./model-call/testing";

beforeEach(() => modelCalls.reset());

const input = {
  query: "PostgreSQL documentation", userId: "owner", runId: "recurring-run-1",
  signal: new AbortController().signal,
};
const cited = { url: "https://www.postgresql.org/docs/", title: "PostgreSQL Documentation", snippet: "" };

it("asks for one provider web search, attributed to the run, and returns only the cited pages", async () => {
  modelCalls.reply({ text: "Model prose with an uncited link to https://unused.example", searchResults: [cited] });
  await expect(searchRecurringTask(input)).resolves.toEqual([cited]);
  expect(modelCalls.requests).toHaveLength(1);
  expect(modelCalls.requests[0]).toMatchObject({
    workflow: "chat", userId: "owner", safeToRetry: false, maxInferenceAttempts: 1, effort: "low",
    taskAttribution: { taskKind: "agent_background_task", taskId: input.runId },
    automaticInference: { source: "recurring_task_search", key: input.runId },
  });
  expect(modelCalls.turns[0].webSearch).toEqual({ maxResults: 10 });
  expect(modelCalls.turns[0].messages[1]).toEqual({ role: "user", content: input.query });
});

it("allows an empty result after a verified search", async () => {
  modelCalls.reply({ searchResults: [] });
  await expect(searchRecurringTask(input)).resolves.toEqual([]);
});

it.each([
  { stopReason: "end" as const },
  { stopReason: "truncated" as const },
])("rejects a reply that did not search ($stopReason)", async ({ stopReason }) => {
  modelCalls.reply({ text: "No search.", stopReason });
  await expect(searchRecurringTask(input)).rejects.toThrow(/invalid_output/);
});

it("canonicalizes public results and distinguishes malformed payloads from empty searches", () => {
  const hit = { title: "Example opening", url: "https://example.org/post?a=2&utm_source=alert#top", snippet: " Apply online " };
  expect(recurringSearchMatches({ results: [
    hit, { ...hit, url: "https://example.org/post?a=2" }, { ...hit, url: "http://127.0.0.1/post" },
  ] })).toEqual([{ title: hit.title, url: "https://example.org/post?a=2", snippet: "Apply online" }]);
  expect(recurringSearchMatches({ results: [] })).toEqual([]);
  expect(() => recurringSearchMatches({ pending: true })).toThrow("RECURRING_SEARCH_INVALID_RESULT");
});
