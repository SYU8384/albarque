import { describe, expect, it } from "vitest";
import { policyEvaluationCacheKey, type CompiledMailPolicyV2 } from "./email-policy-engine";

const message = { id: "m1", sender: "a@example.org", subject: "Hello", text: "Body" };
const policy: CompiledMailPolicyV2 = {
  version: 2,
  definitionHash: "definition-1",
  target: { kind: "category", id: "c1" },
  clauses: [{ conditions: [{ type: "subject_contains", value: "hello" }], semanticCondition: null }],
  vetoes: [],
  executionClass: "fast",
  explanation: []
};

describe("email policy evaluation cache", () => {
  it("invalidates when message content, policy version, or evaluator version changes", () => {
    const base = policyEvaluationCacheKey({ message, policies: [{ id: "p1", version: 1, policy }], evaluatorVersion: "v1" });
    const messageChanged = policyEvaluationCacheKey({ message: { ...message, text: "Changed" }, policies: [{ id: "p1", version: 1, policy }], evaluatorVersion: "v1" });
    const policyChanged = policyEvaluationCacheKey({ message, policies: [{ id: "p1", version: 2, policy }], evaluatorVersion: "v1" });
    const evaluatorChanged = policyEvaluationCacheKey({ message, policies: [{ id: "p1", version: 1, policy }], evaluatorVersion: "v2" });

    expect(new Set([base, messageChanged, policyChanged, evaluatorChanged])).toHaveLength(4);
  });
});
