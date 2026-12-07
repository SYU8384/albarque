import { createHash } from "node:crypto";
import { mailStatusFor, normalizeTriageQueue, patchForMailStatus } from "@/lib/triage-decision";
import type { EmailTriagePriority, EmailTriageRuleConditionGroup, EmailTriageRuleMatchType } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import { definitionFingerprint, normalizeOrganizationRuleDefinition, organizationRuleMatchesMessage, organizationRuleProtectionReason } from "./organization-triage-rules";
import type { OrganizationRuleDefinition, OrganizationRuleMessageEvidence, OrganizationRuleSource, OrganizationRuleStatus, OrganizationRuleWorkflow } from "./organization-triage-rules";

type Db = ReturnType<typeof createSupabaseAdmin>;
type ConditionRow = { group_index: number; condition_index: number; match_type: EmailTriageRuleMatchType; match_value: string };
type RuleRow = {
  id: string; organization_scope: string; status: OrganizationRuleStatus; source: OrganizationRuleSource; intent: string;
  target_workflow_view: OrganizationRuleWorkflow | null; target_priority?: EmailTriagePriority | null;
  definition_fingerprint: string; version?: number | null; evidence_count?: number | null; redacted_examples?: unknown;
  match_count?: number | null; false_positive_count?: number | null; distinct_correction_users?: number | null;
  last_matched_at?: string | null; last_corrected_at?: string | null; reviewed_by_admin?: string | null;
  reviewed_at?: string | null; review_reason?: string | null; replaces_rule_id?: string | null;
  superseded_by_rule_id?: string | null; migration_warning?: string | null; created_at?: string; updated_at?: string;
  email_organization_triage_rule_conditions?: ConditionRow[];
  email_organization_triage_rule_previews?: Record<string, unknown>[];
  email_organization_triage_rule_apply_runs?: Record<string, unknown>[];
};
type MessageRow = {
  id: string; user_id: string; sender?: string | null; normalized_from_email?: string | null;
  dkim_domain?: string | null; spf_result?: string | null; dmarc_result?: string | null; return_path?: string | null;
  list_id?: string | null; subject?: string | null; text_body?: string | null; html_body?: string | null;
  triage_queue?: string | null; triage_priority?: string | null; triage_disposition?: string | null;
  triage_flags?: string[] | null; triage_user_locked_fields?: string[] | null; classifier_source?: string | null;
  matched_rule_id?: string | null; triage_updated_at?: string | null; updated_at?: string | null;
  triage_decision_evidence?: unknown;
};

export type OrganizationRulePreview = {
  id: string; status: "running" | "succeeded" | "failed"; definitionFingerprint: string;
  scannedCount: number; matchedCount: number; protectedCount: number; conflictCount: number;
  workflowCounts: Record<string, number>; conflictingRuleIds: string[]; redactedExamples: string[];
  failureReason?: string; startedAt?: string; completedAt?: string;
};
export type OrganizationRuleApplyRun = {
  id: string; status: "pending" | "running" | "succeeded" | "failed"; total: number; completed: number;
  applied: number; skipped: number; failed: number; failureReason?: string; createdAt?: string; completedAt?: string;
};
type OrganizationTriageRule = OrganizationRuleDefinition & {
  id: string; organizationScope: string; status: OrganizationRuleStatus; source: OrganizationRuleSource; version: number;
  definitionFingerprint: string; evidenceCount: number; redactedExamples: string[]; matchCount: number;
  correctionCount: number; distinctCorrectionUsers: number; lastMatchedAt?: string; lastCorrectedAt?: string;
  reviewedByAdmin?: string; reviewedAt?: string; reviewReason?: string; replacesRuleId?: string;
  supersededByRuleId?: string; migrationWarning?: string; createdAt?: string; updatedAt?: string;
  latestPreview?: OrganizationRulePreview; latestApplyRun?: OrganizationRuleApplyRun;
};

const RULE_SELECT = "*";

export async function listOrganizationTriageRules(
  options: { status?: OrganizationRuleStatus | "all"; source?: OrganizationRuleSource | "all"; limit?: number } = {},
  db: Db = createSupabaseAdmin()
) {
  let query = db.from("email_organization_triage_rules").select(RULE_SELECT).eq("organization_scope", organizationScope()).order("updated_at", { ascending: false })
    .limit(Math.min(Math.max(Math.floor(options.limit ?? 100), 1), 500));
  if (options.status && options.status !== "all") query = query.eq("status", options.status);
  if (options.source && options.source !== "all") query = query.eq("source", options.source);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = await hydrateRuleRows((data ?? []) as RuleRow[], db);
  return rows.map(mapRule);
}

export async function getOrganizationTriageRuleHealth(db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.rpc("om_get_email_organization_triage_rule_health", {
    p_organization_scope: organizationScope()
  });
  if (error) throw new Error(error.message);
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  const recentMatches = Number(row?.recent_matches ?? 0);
  const recentCorrections = Number(row?.recent_corrections ?? 0);
  return {
    active: Number(row?.active_rules ?? 0),
    needsReview: Number(row?.needs_review_rules ?? 0),
    recentMatches,
    recentCorrectionRate: recentMatches ? recentCorrections / recentMatches : 0
  };
}

export async function getOrganizationTriageRule(ruleId: string, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.from("email_organization_triage_rules").select(RULE_SELECT)
    .eq("organization_scope", organizationScope()).eq("id", ruleId).single();
  if (error || !data) throw new Error(error?.message ?? "Organization rule not found.");
  const [row] = await hydrateRuleRows([data as RuleRow], db);
  return mapRule(row);
}

async function hydrateRuleRows(rows: RuleRow[], db: Db): Promise<RuleRow[]> {
  if (!rows.length) return rows;
  const ruleIds = rows.map((row) => row.id);
  const [conditionsResult, previewsResult, applyRunsResult] = await Promise.all([
    db.from("email_organization_triage_rule_conditions")
      .select("rule_id,group_index,condition_index,match_type,match_value").in("rule_id", ruleIds),
    db.from("email_organization_triage_rule_previews").select("*").in("rule_id", ruleIds),
    db.from("email_organization_triage_rule_apply_runs").select("*").in("rule_id", ruleIds)
  ]);
  if (conditionsResult.error) throw new Error(conditionsResult.error.message);
  if (previewsResult.error) throw new Error(previewsResult.error.message);
  if (applyRunsResult.error) throw new Error(applyRunsResult.error.message);
  const conditionsByRule = groupRowsByRuleId((conditionsResult.data ?? []) as Array<ConditionRow & { rule_id: string }>);
  const previewsByRule = groupRowsByRuleId((previewsResult.data ?? []) as Array<Record<string, unknown> & { rule_id: string }>);
  const applyRunsByRule = groupRowsByRuleId((applyRunsResult.data ?? []) as Array<Record<string, unknown> & { rule_id: string }>);
  return rows.map((row) => ({
    ...row,
    email_organization_triage_rule_conditions: conditionsByRule.get(row.id) ?? [],
    email_organization_triage_rule_previews: previewsByRule.get(row.id) ?? [],
    email_organization_triage_rule_apply_runs: applyRunsByRule.get(row.id) ?? []
  }));
}

function groupRowsByRuleId<T extends { rule_id: string }>(rows: T[]) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) grouped.set(row.rule_id, [...(grouped.get(row.rule_id) ?? []), row]);
  return grouped;
}

export async function createOrganizationTriageRuleDraft(
  adminUserId: string,
  input: {
    intent: string; groups: EmailTriageRuleConditionGroup[];
    effect: { workflow?: OrganizationRuleWorkflow | null; priority?: EmailTriagePriority | null };
    source?: OrganizationRuleSource; evidenceCount?: number; redactedExamples?: string[]; replacesRuleId?: string;
  },
  db: Db = createSupabaseAdmin()
) {
  const definition = normalizeOrganizationRuleDefinition(input);
  let version = 1;
  if (input.replacesRuleId) {
    const current = await getOrganizationTriageRule(input.replacesRuleId, db);
    if (current.status !== "active" && current.status !== "needs_review") throw new Error("Only an active organization rule can be revised.");
    version = current.version + 1;
  }
  const now = new Date().toISOString();
  const first = definition.groups[0].conditions[0];
  const { data, error } = await db.from("email_organization_triage_rules").insert({
    organization_scope: organizationScope(), status: "proposed", source: input.source ?? "manual", intent: definition.intent,
    target_workflow_view: definition.effect.workflow ?? null, target_priority: definition.effect.priority ?? null,
    target_queue: queueForWorkflow(definition.effect.workflow), legacy_match_type: first.matchType,
    legacy_pattern: first.matchValue, legacy_target_disposition: "inbox", target_flags: [], label_slugs: [],
    reason: definition.intent, definition_fingerprint: definitionFingerprint(definition), version,
    replaces_rule_id: input.replacesRuleId ?? null, evidence_count: Math.max(0, Math.floor(input.evidenceCount ?? 0)),
    redacted_examples: examples(input.redactedExamples), reviewed_by_admin: null, reviewed_at: null,
    preview_required: true, updated_at: now
  }).select("*").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create organization rule proposal.");
  const rows = definition.groups.flatMap((group, groupIndex) => group.conditions.map((condition, conditionIndex) => ({
    rule_id: data.id, group_index: groupIndex, condition_index: conditionIndex,
    match_type: condition.matchType, match_value: condition.matchValue, updated_at: now
  })));
  const { error: conditionError } = await db.from("email_organization_triage_rule_conditions").insert(rows);
  if (conditionError) {
    await db.from("email_organization_triage_rules").delete().eq("id", data.id);
    throw new Error(conditionError.message);
  }
  void adminUserId;
  return getOrganizationTriageRule(data.id, db);
}

export async function reviewOrganizationTriageRule(
  adminUserId: string, ruleId: string, action: "activate" | "disable" | "reject" | "acknowledge",
  reason?: string, db: Db = createSupabaseAdmin()
) {
  const current = await getOrganizationTriageRule(ruleId, db);
  if (action === "activate") {
    const { error } = await db.rpc("om_activate_email_organization_triage_rule", { p_rule_id: ruleId, p_admin_user_id: adminUserId });
    if (error) throw new Error(error.message);
    return getOrganizationTriageRule(ruleId, db);
  }
  if (action === "reject" && current.status !== "proposed") throw new Error("Only proposals can be rejected.");
  if (action === "acknowledge" && current.status !== "needs_review") throw new Error("Only rules needing review can be acknowledged.");
  const status = action === "disable" ? "disabled" : action === "reject" ? "rejected" : "active";
  const now = new Date().toISOString();
  const { error } = await db.from("email_organization_triage_rules").update({
    status, reviewed_by_admin: adminUserId, reviewed_at: now, review_reason: reason?.trim() || null,
    needs_review_at: null, updated_at: now
  }).eq("id", ruleId);
  if (error) throw new Error(error.message);
  return getOrganizationTriageRule(ruleId, db);
}

export async function startOrganizationTriageRulePreview(
  adminUserId: string, ruleId: string, db: Db = createSupabaseAdmin()
) {
  const rule = await getOrganizationTriageRule(ruleId, db);
  const started = new Date().toISOString();
  const { data, error } = await db.from("email_organization_triage_rule_previews").insert({
    rule_id: ruleId, requested_by_admin: adminUserId, definition_fingerprint: rule.definitionFingerprint,
    status: "running", started_at: started, updated_at: started
  }).select("*").single();
  if (error || !data) throw new Error(error?.message ?? "Could not start organization-rule preview.");
  return mapPreview(data as Record<string, unknown>);
}

export async function processOrganizationTriageRulePreview(
  ruleId: string, previewId: string, db: Db = createSupabaseAdmin()
) {
  const rule = await getOrganizationTriageRule(ruleId, db);
  const { data: run, error: runError } = await db.from("email_organization_triage_rule_previews")
    .select("*").eq("id", previewId).eq("rule_id", ruleId).single();
  if (runError || !run) throw new Error(runError?.message ?? "Organization-rule preview not found.");
  if (String(run.definition_fingerprint) !== rule.definitionFingerprint) {
    const stale = new Date().toISOString();
    await db.from("email_organization_triage_rule_previews").update({
      status: "failed", failure_reason: "The rule definition changed before preview processing.",
      completed_at: stale, updated_at: stale
    }).eq("id", previewId);
    throw new Error("The rule definition changed before preview processing.");
  }
  if (run.status === "succeeded" || run.status === "failed") return mapPreview(run as Record<string, unknown>);
  try {
    const active = (await listOrganizationTriageRules({ status: "all", limit: 500 }, db))
      .filter((item) => item.id !== rule.id && (item.status === "active" || item.status === "needs_review"));
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const messages: MessageRow[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await db.from("email_messages").select("*").gte("received_at", since)
        .order("received_at", { ascending: false }).range(offset, offset + 999);
      if (error) throw new Error(error.message);
      const page = (data ?? []) as MessageRow[];
      messages.push(...page);
      if (page.length < 1000) break;
    }
    let matched = 0; let protectedCount = 0; let conflictCount = 0;
    const workflows: Record<string, number> = {}; const conflicts = new Set<string>();
    const redacted: string[] = []; const items: Record<string, unknown>[] = [];
    for (const message of messages) {
      const evidence = evidenceForMessage(message);
      if (!organizationRuleMatchesMessage(rule, evidence)) continue;
      matched += 1;
      const workflow = workflowForQueue(message.triage_queue);
      workflows[workflow] = (workflows[workflow] ?? 0) + 1;
      const isProtected = Boolean(protectionReasonForMessage(message));
      if (isProtected) protectedCount += 1;
      const overlapIds = active.filter((item) => organizationRuleMatchesMessage(item, evidence))
        .filter((item) => item.effect.workflow !== rule.effect.workflow || (item.effect.priority ?? null) !== (rule.effect.priority ?? null))
        .map((item) => item.id);
      if (overlapIds.length) { conflictCount += 1; overlapIds.forEach((id) => conflicts.add(id)); }
      if (redacted.length < 5) redacted.push(redactedExample(message));
      items.push({
        preview_id: previewId, rule_id: rule.id, user_id: message.user_id, message_id: message.id,
        protected: isProtected, conflict_rule_ids: overlapIds, state_fingerprint: stateFingerprint(message)
      });
    }
    for (let index = 0; index < items.length; index += 500) {
      const { error } = await db.from("email_organization_triage_rule_preview_items").insert(items.slice(index, index + 500));
      if (error) throw new Error(error.message);
    }
    const completed = new Date().toISOString();
    const { data, error } = await db.from("email_organization_triage_rule_previews").update({
      status: "succeeded", scanned_count: messages.length, matched_count: matched, protected_count: protectedCount,
      conflict_count: conflictCount, workflow_counts: workflows, conflicting_rule_ids: Array.from(conflicts),
      redacted_examples: redacted, completed_at: completed, updated_at: completed
    }).eq("id", previewId).select("*").single();
    if (error || !data) throw new Error(error?.message ?? "Could not complete preview.");
    return mapPreview(data as Record<string, unknown>);
  } catch (error) {
    const failed = new Date().toISOString();
    await db.from("email_organization_triage_rule_previews").update({
      status: "failed", failure_reason: error instanceof Error ? error.message : "Unknown preview failure.",
      completed_at: failed, updated_at: failed
    }).eq("id", previewId);
    throw error;
  }
}

export async function startOrganizationTriageRuleRecentApplication(
  adminUserId: string, ruleId: string, db: Db = createSupabaseAdmin()
) {
  const rule = await getOrganizationTriageRule(ruleId, db);
  const preview = rule.latestPreview;
  if ((rule.status !== "active" && rule.status !== "needs_review") || !preview || preview.status !== "succeeded"
      || preview.definitionFingerprint !== rule.definitionFingerprint) {
    throw new Error("A fresh successful preview of the active definition is required.");
  }
  const now = new Date().toISOString();
  const { data, error } = await db.from("email_organization_triage_rule_apply_runs").insert({
    rule_id: rule.id, preview_id: preview.id, requested_by_admin: adminUserId,
    definition_fingerprint: rule.definitionFingerprint, status: "running", updated_at: now
  }).select("*").single();
  if (error || !data) throw new Error(error?.message ?? "Could not start recent application.");
  return mapApplyRun(data as Record<string, unknown>);
}

export async function processOrganizationTriageRuleRecentApplication(
  ruleId: string, runId: string, db: Db = createSupabaseAdmin()
) {
  const rule = await getOrganizationTriageRule(ruleId, db);
  const { data: run, error: runError } = await db.from("email_organization_triage_rule_apply_runs")
    .select("*").eq("id", runId).eq("rule_id", ruleId).single();
  if (runError || !run) throw new Error(runError?.message ?? "Organization-rule recent-application run not found.");
  if (run.status === "succeeded" || run.status === "failed") return mapApplyRun(run as Record<string, unknown>);
  if (String(run.definition_fingerprint) !== rule.definitionFingerprint) {
    const stale = new Date().toISOString();
    await db.from("email_organization_triage_rule_apply_runs").update({
      status: "failed", failure_reason: "The rule definition changed before recent application.",
      completed_at: stale, updated_at: stale
    }).eq("id", runId);
    throw new Error("The rule definition changed before recent application.");
  }
  try {
    const { data: items, error: itemError } = await db.from("email_organization_triage_rule_preview_items")
      .select("*").eq("preview_id", run.preview_id);
    if (itemError) throw new Error(itemError.message);
    const result = { runId, total: 0, applied: 0, skipped: 0, failed: 0 };
    for (const item of (items ?? []) as Array<Record<string, unknown>>) {
      result.total += 1;
      const userId = String(item.user_id); const messageId = String(item.message_id);
      let status: "applied" | "skipped" | "failed" = "skipped"; let lastError: string | null = null;
      try {
        const { data: current } = await db.from("email_messages").select("*").eq("user_id", userId).eq("id", messageId).single();
        const message = current as MessageRow | null;
        if (!message || Boolean(item.protected) || (Array.isArray(item.conflict_rule_ids) && item.conflict_rule_ids.length > 0) || stateFingerprint(message) !== String(item.state_fingerprint)
            || protectionReasonForMessage(message) || !organizationRuleMatchesMessage(rule, evidenceForMessage(message))) {
          result.skipped += 1;
        } else {
          const { error } = await db.rpc("om_apply_email_organization_triage_rules", {
            p_organization_scope: rule.organizationScope, p_user_id: userId, p_message_id: messageId,
            p_rule_ids: [rule.id], p_queue: queueForWorkflow(rule.effect.workflow), p_priority: rule.effect.priority ?? null,
            p_intent: rule.intent, p_source: rule.source, p_version: rule.version
          });
          if (error) throw new Error(error.message);
          status = "applied"; result.applied += 1;
        }
      } catch (error) {
        status = "failed"; result.failed += 1; lastError = error instanceof Error ? error.message : "Unknown apply failure.";
      }
      const { error: itemWriteError } = await db.from("email_organization_triage_rule_apply_items").upsert({
        run_id: runId, user_id: userId, message_id: messageId, expected_state_fingerprint: String(item.state_fingerprint),
        status, attempts: 1, last_error: lastError, completed_at: new Date().toISOString(), updated_at: new Date().toISOString()
      }, { onConflict: "run_id,message_id" });
      if (itemWriteError) throw new Error(itemWriteError.message);
    }
    const completed = new Date().toISOString();
    const { data, error } = await db.from("email_organization_triage_rule_apply_runs").update({
      status: result.failed ? "failed" : "succeeded", total: result.total, completed: result.total,
      applied: result.applied, skipped: result.skipped, failed: result.failed,
      failure_reason: result.failed ? "One or more messages could not be updated." : null,
      completed_at: completed, updated_at: completed
    }).eq("id", runId).select("*").single();
    if (error || !data) throw new Error(error?.message ?? "Could not complete recent application.");
    return mapApplyRun(data as Record<string, unknown>);
  } catch (error) {
    const failed = new Date().toISOString();
    await db.from("email_organization_triage_rule_apply_runs").update({
      status: "failed", failure_reason: error instanceof Error ? error.message : "Unknown recent-application failure.",
      completed_at: failed, updated_at: failed
    }).eq("id", runId);
    throw error;
  }
}

export async function applyActiveOrganizationTriageRules(
  userId: string, messageId: string, db: Db = createSupabaseAdmin()
): Promise<{ matched: false; reason?: string } | { matched: true; message: MessageRow; ruleIds: string[]; priorityOnly?: true }> {
  const { data, error } = await db.from("email_messages").select("*").eq("user_id", userId).eq("id", messageId).single();
  if (error || !data) throw new Error(error?.message ?? "Email message not found.");
  const message = data as MessageRow;
  const reason = protectionReasonForMessage(message);
  if (reason) return { matched: false, reason };
  const rules = (await listOrganizationTriageRules({ status: "all", limit: 500 }, db))
    .filter((rule) => rule.status === "active" || rule.status === "needs_review")
    .filter((rule) => organizationRuleMatchesMessage(rule, evidenceForMessage(message)));
  if (!rules.length) return { matched: false };
  const first = rules[0];
  const divergent = rules.some((rule) => rule.effect.workflow !== first.effect.workflow || (rule.effect.priority ?? null) !== (first.effect.priority ?? null));
  if (divergent) {
    const now = new Date().toISOString();
    await db.from("email_organization_triage_rules").update({
      status: "needs_review", needs_review_at: now,
      review_reason: "A previously unseen divergent overlap matched future mail.", updated_at: now
    }).in("id", rules.map((rule) => rule.id));
    return { matched: false, reason: "Conflicting organization rules matched; normal triage continues." };
  }
  const ruleIds = rules.map((rule) => rule.id);
  if (!first.effect.workflow) ruleIds.sort();
  const { data: updated, error: updateError } = await db.rpc("om_apply_email_organization_triage_rules", {
    p_organization_scope: first.organizationScope, p_user_id: userId, p_message_id: messageId,
    p_rule_ids: ruleIds, p_queue: queueForWorkflow(first.effect.workflow), p_priority: first.effect.priority ?? null,
    p_intent: first.intent, p_source: first.source, p_version: first.version
  });
  if (updateError || !updated) throw new Error(updateError?.message ?? "Could not apply organization rule.");
  return { matched: true, message: updated as MessageRow, ruleIds, ...(!first.effect.workflow ? { priorityOnly: true } : {}) };
}

function mapRule(row: RuleRow): OrganizationTriageRule {
  const grouped = new Map<number, ConditionRow[]>();
  for (const condition of row.email_organization_triage_rule_conditions ?? []) {
    grouped.set(condition.group_index, [...(grouped.get(condition.group_index) ?? []), condition]);
  }
  const groups = Array.from(grouped.entries()).sort(([a], [b]) => a - b).map(([, conditions]) => ({
    conditions: conditions.sort((a, b) => a.condition_index - b.condition_index)
      .map((item) => ({ matchType: item.match_type, matchValue: item.match_value }))
  }));
  const previews = (row.email_organization_triage_rule_previews ?? []).map(mapPreview)
    .sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));
  const applyRuns = (row.email_organization_triage_rule_apply_runs ?? []).map(mapApplyRun)
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
  return {
    id: row.id, organizationScope: row.organization_scope, status: row.status, source: row.source, intent: row.intent, groups,
    effect: { ...(row.target_workflow_view ? { workflow: row.target_workflow_view } : {}), ...(row.target_priority ? { priority: row.target_priority } : {}) },
    version: row.version ?? 1, definitionFingerprint: row.definition_fingerprint,
    evidenceCount: row.evidence_count ?? 0, redactedExamples: examples(row.redacted_examples),
    matchCount: row.match_count ?? 0, correctionCount: row.false_positive_count ?? 0,
    distinctCorrectionUsers: row.distinct_correction_users ?? 0,
    ...(row.last_matched_at ? { lastMatchedAt: row.last_matched_at } : {}),
    ...(row.last_corrected_at ? { lastCorrectedAt: row.last_corrected_at } : {}),
    ...(row.reviewed_by_admin ? { reviewedByAdmin: row.reviewed_by_admin } : {}),
    ...(row.reviewed_at ? { reviewedAt: row.reviewed_at } : {}),
    ...(row.review_reason ? { reviewReason: row.review_reason } : {}),
    ...(row.replaces_rule_id ? { replacesRuleId: row.replaces_rule_id } : {}),
    ...(row.superseded_by_rule_id ? { supersededByRuleId: row.superseded_by_rule_id } : {}),
    ...(row.migration_warning ? { migrationWarning: row.migration_warning } : {}),
    ...(row.created_at ? { createdAt: row.created_at } : {}),
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
    ...(previews[0] ? { latestPreview: previews[0] } : {}),
    ...(applyRuns[0] ? { latestApplyRun: applyRuns[0] } : {})
  };
}
function mapApplyRun(row: Record<string, unknown>): OrganizationRuleApplyRun {
  return {
    id: String(row.id), status: row.status as OrganizationRuleApplyRun["status"],
    total: Number(row.total ?? 0), completed: Number(row.completed ?? 0), applied: Number(row.applied ?? 0),
    skipped: Number(row.skipped ?? 0), failed: Number(row.failed ?? 0),
    ...(row.failure_reason ? { failureReason: String(row.failure_reason) } : {}),
    ...(row.created_at ? { createdAt: String(row.created_at) } : {}),
    ...(row.completed_at ? { completedAt: String(row.completed_at) } : {})
  };
}
function mapPreview(row: Record<string, unknown>): OrganizationRulePreview {
  return {
    id: String(row.id), status: row.status as OrganizationRulePreview["status"],
    definitionFingerprint: String(row.definition_fingerprint), scannedCount: Number(row.scanned_count ?? 0),
    matchedCount: Number(row.matched_count ?? 0), protectedCount: Number(row.protected_count ?? 0),
    conflictCount: Number(row.conflict_count ?? 0), workflowCounts: numberRecord(row.workflow_counts),
    conflictingRuleIds: stringArray(row.conflicting_rule_ids), redactedExamples: examples(row.redacted_examples),
    ...(row.failure_reason ? { failureReason: String(row.failure_reason) } : {}),
    ...(row.started_at ? { startedAt: String(row.started_at) } : {}),
    ...(row.completed_at ? { completedAt: String(row.completed_at) } : {})
  };
}
function evidenceForMessage(message: MessageRow): OrganizationRuleMessageEvidence {
  const authenticated = String(message.dmarc_result ?? "").toLowerCase() === "pass"
    || String(message.spf_result ?? "").toLowerCase() === "pass" || Boolean(message.dkim_domain);
  const sender = address(message.normalized_from_email ?? message.sender);
  return {
    normalizedFromEmail: sender, authenticatedSender: authenticated ? sender : undefined,
    authenticatedDomain: authenticated ? domain(message.dkim_domain) ?? domainFromAddress(message.return_path) ?? domainFromAddress(sender) : undefined,
    listId: message.list_id, subject: message.subject ?? "",
    text: ((message.text_body ?? "") + " " + (message.html_body ?? "").replace(/<[^>]*>/g, " ")).toLowerCase()
  };
}
function protectionReasonForMessage(message: MessageRow) {
  return organizationRuleProtectionReason({
    matchedRuleId: message.matched_rule_id,
    classifierSource: message.classifier_source,
    disposition: message.triage_disposition,
    lockedFields: message.triage_user_locked_fields
  });
}
function queueForWorkflow(workflow?: OrganizationRuleWorkflow) {
  if (!workflow) return null;
  return (workflow === "suggestions"
    ? patchForMailStatus("suggestions", "to_do")
    : patchForMailStatus(workflow)).queue;
}
function workflowForQueue(queue?: string | null) {
  return mailStatusFor({ queue: normalizeTriageQueue(queue) ?? "fyi", disposition: "inbox" });
}
function stateFingerprint(message: MessageRow) {
  return createHash("sha256").update(JSON.stringify({
    queue: message.triage_queue ?? null, priority: message.triage_priority ?? null,
    disposition: message.triage_disposition ?? null, flags: message.triage_flags ?? [],
    locked: message.triage_user_locked_fields ?? [], source: message.classifier_source ?? null,
    personalRule: message.matched_rule_id ?? null, updatedAt: message.triage_updated_at ?? message.updated_at ?? null
  })).digest("hex");
}
function redactedExample(message: MessageRow) {
  const senderDomain = domainFromAddress(address(message.normalized_from_email ?? message.sender));
  const subject = String(message.subject ?? "").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b\d{4,}\b/g, "[number]").slice(0, 100);
  return [senderDomain ? "@" + senderDomain : "sender redacted", subject ? "subject: " + subject : ""].filter(Boolean).join(" - ");
}
function examples(value: unknown) {
  return (Array.isArray(value) ? value : []).map((item) => String(item).replace(/\s+/g, " ").trim())
    .filter(Boolean).slice(0, 5).map((item) => item.slice(0, 240));
}
function stringArray(value: unknown) { return Array.isArray(value) ? value.map(String) : []; }
function numberRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, count]) => [key, Number(count ?? 0)]));
}
function organizationScope() {
  const configured = process.env.ALBARQUE_ORGANIZATION_SCOPE?.trim().toLowerCase();
  if (!configured) return "default";
  if (!/^[a-z0-9][a-z0-9_-]{0,119}$/.test(configured)) {
    throw new Error("ALBARQUE_ORGANIZATION_SCOPE must be a stable lowercase slug.");
  }
  return configured;
}
function address(value?: string | null) {
  if (!value) return undefined;
  const normalized = (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : undefined;
}
function domain(value?: string | null) {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase().replace(/^@/, "");
  return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(normalized) ? normalized : undefined;
}
function domainFromAddress(value?: string | null) { return value?.split("@")[1]?.toLowerCase(); }
