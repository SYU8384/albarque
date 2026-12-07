import { describe, expect, it } from "vitest";
import { listOrganizationTriageRules } from "./organization-triage-rule-store";

type QueryCall = { table: string; select: string; inValues?: string[] };

function fakeDb(ruleRows: Record<string, unknown>[] = [{
  id: "rule-1", organization_scope: "default", status: "active", source: "manual",
  intent: "Route authenticated Hollin mail", target_workflow_view: "important",
  target_priority: "high", definition_fingerprint: "fingerprint"
}]) {
  const calls: QueryCall[] = [];
  const rowsByTable: Record<string, Record<string, unknown>[]> = {
    email_organization_triage_rules: ruleRows,
    email_organization_triage_rule_conditions: [{
      rule_id: "rule-1", group_index: 0, condition_index: 0,
      match_type: "authenticated_domain", match_value: "hollin.jp"
    }],
    email_organization_triage_rule_previews: [{
      id: "preview-1", rule_id: "rule-1", status: "succeeded", definition_fingerprint: "fingerprint",
      scanned_count: 10, matched_count: 2, protected_count: 0, conflict_count: 0,
      workflow_counts: {}, conflicting_rule_ids: [], redacted_examples: []
    }],
    email_organization_triage_rule_apply_runs: [{
      id: "run-1", rule_id: "rule-1", status: "succeeded", total: 2, completed: 2,
      applied: 2, skipped: 0, failed: 0
    }]
  };
  const db = {
    from(table: string) {
      const call: QueryCall = { table, select: "" };
      const query = {
        select(select: string) { call.select = select; calls.push(call); return query; },
        eq() { return query; },
        order() { return query; },
        limit() { return query; },
        in(_column: string, values: string[]) { call.inValues = values; return query; },
        then(resolve: (value: unknown) => unknown) {
          return Promise.resolve({ data: rowsByTable[table] ?? [], error: null }).then(resolve);
        }
      };
      return query;
    }
  };
  return { db, calls };
}

describe("organization triage rule store", () => {
  it("loads rule relations separately instead of issuing a PostgREST multi-embed query", async () => {
    const { db, calls } = fakeDb();

    const rules = await listOrganizationTriageRules({}, db as never);

    expect(calls).toEqual([
      { table: "email_organization_triage_rules", select: "*" },
      {
        table: "email_organization_triage_rule_conditions",
        select: "rule_id,group_index,condition_index,match_type,match_value",
        inValues: ["rule-1"]
      },
      { table: "email_organization_triage_rule_previews", select: "*", inValues: ["rule-1"] },
      { table: "email_organization_triage_rule_apply_runs", select: "*", inValues: ["rule-1"] }
    ]);
    expect(rules).toMatchObject([{
      id: "rule-1",
      groups: [{ conditions: [{ matchType: "authenticated_domain", matchValue: "hollin.jp" }] }],
      latestPreview: { id: "preview-1", status: "succeeded" },
      latestApplyRun: { id: "run-1", status: "succeeded" }
    }]);
  });

  it("does not query child tables when there are no organization rules", async () => {
    const { db, calls } = fakeDb([]);

    await expect(listOrganizationTriageRules({}, db as never)).resolves.toEqual([]);
    expect(calls).toEqual([{ table: "email_organization_triage_rules", select: "*" }]);
  });
});
