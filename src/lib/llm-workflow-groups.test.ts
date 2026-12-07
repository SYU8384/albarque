import { expect, it } from "vitest";
import { LLM_WORKFLOWS, summarizeLlms, type LlmSnapshot } from "./llm-admin";
import { LLM_WORKFLOW_GROUPS, groupOperations, groupRouting, liveLlmOperations } from "./llm-workflow-groups";
const empty: LlmSnapshot = { connections: [], models: [], routes: [], activity: [], operations: [], blockedJobs: 0 };
it("groups every supported operation exactly once and distinguishes four compatibility modes", () => {
  const all = LLM_WORKFLOW_GROUPS.flatMap(groupOperations);
  expect(LLM_WORKFLOW_GROUPS).toHaveLength(6);
  expect([...all].sort()).toEqual([...LLM_WORKFLOWS].sort());
  expect(new Set(all).size).toBe(all.length);
  expect(liveLlmOperations).toHaveLength(19);
  expect(liveLlmOperations).not.toContain("generate_indexes");
});
it("reports differing existing routes without silently picking the first model", () => {
  const s: LlmSnapshot = { ...empty, routes: [{ workflow: "chat", model_ids: ["one"], version: 4 }, { workflow: "manage_memory", model_ids: ["two"], version: 7 }] };
  const route = groupRouting(s, LLM_WORKFLOW_GROUPS[0]);
  expect(route.mixed).toBe(true); expect(route.modelIds).toEqual([]);
  expect(route.versions).toMatchObject({ chat: 4, manage_memory: 7, bootstrap_profile: 0 });
});
it("health reports product workflow counts rather than internal mode counts", () => {
  expect(summarizeLlms(empty).affectedWorkflows).toBe(6);
  const now = new Date().toISOString();
  const s: LlmSnapshot = { ...empty, connections: [{ id: "c", name: "C", provider: "p", runtime_ref: "r", account_scope: "a", enabled: true, applied_version: 1, desired_version: 1, health: "working", checked_at: now, last_success_at: now, error_code: null, max_concurrency: 5 }],
    models: [{ id: "m", connection_id: "c", name: "M", model_key: "m", capabilities: ["json", "tools"], enabled: true, verified_at: now, verified_version: 1 }],
    routes: liveLlmOperations.map((workflow) => ({ workflow, model_ids: ["m"], version: 1 })) };
  expect(summarizeLlms(s)).toMatchObject({ state: "Working", affectedWorkflows: 0 });
  s.routes = s.routes.filter((r) => !["compile_email_label_intent", "evaluate_email_policies"].includes(r.workflow));
  expect(summarizeLlms(s).affectedWorkflows).toBe(1);
});
