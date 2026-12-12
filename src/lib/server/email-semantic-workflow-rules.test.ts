import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertSemanticRuleTarget, matchingSemanticRuleGroups } from "./email-semantic-workflow-rules";
import type { EmailMessageTriageRow, SupabaseLike } from "./email-triage-types";
import type { EmailTriageRuleConditionGroup } from "@/lib/types";
const mocks = vi.hoisted(() => ({ evaluate: vi.fn(), entitlement: vi.fn() }));
vi.mock("./smart-email-matching-orchestration", () => ({ evaluateSmartEmailMatching: mocks.evaluate }));
vi.mock("./email-matching-entitlements", () => ({ getEmailMatchingEntitlement: mocks.entitlement }));
const db = {} as SupabaseLike;
const message: EmailMessageTriageRow = { id: "email-1", user_id: "owner", sender: "clinic@example.com", recipients: [], subject: "20%OFF", message_id: "provider-1", references_header: [], attachment_summaries: [], received_at: "2026-10-25T00:00:00Z" };
const groups: EmailTriageRuleConditionGroup[] = [{ conditions: [{ matchType: "semantic_matches", matchValue: "Promotional offers, excluding appointment confirmations and payment problems" }] }];
const rule = { id: "rule", groups, target: { kind: "workflow" as const, view: "fyi" as const } };
beforeEach(() => { vi.clearAllMocks(); mocks.entitlement.mockResolvedValue({ smartMatchingEnabled: true }); mocks.evaluate.mockResolvedValue({ status: "evaluated", matches: [], rejectedDecisions: [] }); });
describe("semantic workflow rules", () => {
 it("matches different intent from one sender without adding a sender-wide rule", async () => {
  mocks.evaluate.mockResolvedValueOnce({ status: "evaluated", matches: [{ policyId: "rule:0" }], rejectedDecisions: [] });
  expect(await matchingSemanticRuleGroups("owner", message, [rule], db, () => true)).toEqual(new Set(["rule:0"]));
  expect(await matchingSemanticRuleGroups("owner", { ...message, subject: "Appointment confirmed" }, [rule], db, () => true)).toEqual(new Set());
  expect(mocks.evaluate.mock.calls[0][0].policies[0].policy.clauses[0].semanticCondition).toContain("excluding appointment confirmations");
  expect(mocks.evaluate.mock.calls[0][0]).toMatchObject({ userId: "owner", message: { id: "email-1" } });
 });
 it("enforces sender gates before inference and bundles remaining OR branches", async () => {
  const scoped = { ...rule, groups: [{ conditions: [{ matchType: "exact_sender" as const, matchValue: "other@example.com" }, ...groups[0].conditions] }] };
  expect(await matchingSemanticRuleGroups("owner", message, [scoped], db, () => false)).toEqual(new Set());
  expect(mocks.evaluate).not.toHaveBeenCalled();
  await matchingSemanticRuleGroups("owner", message, [rule, { ...rule, id: "second" }], db, () => true);
  expect(mocks.evaluate).toHaveBeenCalledTimes(1);
  expect(mocks.evaluate.mock.calls[0][0].policies).toHaveLength(2);
 });
 it("keeps deterministic OR branches available without inference", async () => {
  expect(await matchingSemanticRuleGroups("owner", message, [{ ...rule, groups: [{ conditions: [{ matchType: "exact_sender", matchValue: message.sender }] }] }], db, () => true)).toEqual(new Set(["rule:0"]));
  expect(mocks.evaluate).not.toHaveBeenCalled();
 });
 it.each(["spam", "trash", "done"] as const)("rejects semantic %s destinations", view => {
  expect(() => assertSemanticRuleTarget(groups, { kind: "workflow", view })).toThrow("only Suggestions");
 });
 it.each(["spam", "trash", "done"] as const)("rejects semantic category overrides to %s", workflowView => {
  expect(() => assertSemanticRuleTarget(groups, { kind: "category", labelId: "school", workflowView })).toThrow("only Suggestions");
 });
 it("skips inference when another branch of the same category rule matches", async () => {
  const target = { kind: "category" as const, labelId: "school", workflowView: "important" as const };
  const mixed = { ...rule, target, groups: [...groups, { conditions: [{ matchType: "sender_domain" as const, matchValue: "example.com" }] }] };
  expect(await matchingSemanticRuleGroups("owner", message, [mixed], db, () => true)).toEqual(new Set(["rule:1"]));
  expect(mocks.evaluate).not.toHaveBeenCalled();
  await matchingSemanticRuleGroups("owner", message, [mixed], db, () => false);
  expect(mocks.evaluate.mock.calls[0][0].policies[0].policy.target).toEqual({ kind: "category", id: "school" });
 });
 it("does not report a successful zero-match preview when evaluation is unavailable", async () => {
  mocks.evaluate.mockResolvedValue({ status: "paused", matches: [], rejectedDecisions: [] });
  await expect(matchingSemanticRuleGroups("owner", message, [rule], db, () => true)).rejects.toThrow("unavailable");
 });
 it("retains exact matches when the semantic runtime fails during live triage", async () => {
  mocks.evaluate.mockRejectedValue(new Error("gateway unavailable"));
  const exact = { ...rule, id: "exact", groups: [{ conditions: [{ matchType: "exact_sender" as const, matchValue: message.sender }] }] };
  expect(await matchingSemanticRuleGroups("owner", message, [rule, exact], db, () => true, "ranking")).toEqual(new Set(["exact:0"]));
 });
 it("surfaces an exhausted AI-first allowance", async () => {
  mocks.evaluate.mockResolvedValue({ status: "evaluated", matches: [], rejectedDecisions: [{ reason: "ai_first_allowance_exhausted" }] });
  await expect(matchingSemanticRuleGroups("owner", message, [rule], db, () => true)).rejects.toThrow("allowance");
 });
});
