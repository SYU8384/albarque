import { createHash } from "node:crypto";
import type { AdminEmailTriageFeedbackBatchResult, AdminEmailTriageFeedbackCluster, AdminEmailTriageFeedbackOverview, AdminEmailTriageObservedPattern, EmailTriageFeedback, EmailTriageFeedbackSnapshot, EmailTriageFeedbackStatus, EmailTriageRuleProposal, EmailTriageRuleTarget } from "@/lib/types";
import { createEmailTriageRuleSet } from "./email-triage-rules";
import { createOrganizationTriageRuleDraft } from "./organization-triage-rule-store";
import { proposeEmailTriageRule } from "./email-triage-rule-proposals";
import { createSupabaseAdmin } from "./supabase-admin";
import { mailStatusFor, normalizeStoredDisposition, normalizeTriageFlags, normalizeTriagePriority, normalizeTriageQueue } from "@/lib/triage-decision";

type FeedbackRow = {
  id: string; user_id: string; message_id: string; reason: string; before_triage: EmailTriageFeedbackSnapshot; after_triage: EmailTriageFeedbackSnapshot;
  proposal_status: EmailTriageFeedbackStatus; personal_proposal?: EmailTriageRuleProposal | null; proposal_error?: string | null; created_at?: string; updated_at?: string;
};
type MessageRow = { id: string; sender: string; subject: string; list_id?: string | null; matched_organization_rule_id?: string | null; triage_decision_evidence?: unknown; };
type AdminFeedbackRow = {
  user_id: string;
  cluster_key: string;
  sender_domain?: string | null;
  list_domain?: string | null;
  subject_pattern?: string | null;
  redacted_reason: string;
  before_triage: EmailTriageFeedbackSnapshot;
  after_triage: EmailTriageFeedbackSnapshot;
  created_at?: string;
};
type FeedbackAnalysisRow = {
  cluster_key: string;
  feedback_count: number;
  user_count: number;
  analysis: { summary?: unknown; classification?: unknown };
  proposed_organization_rule_id?: string | null;
  created_at?: string;
};

class EmailTriageFeedbackError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export function emailTriageFeedbackErrorStatus(error: unknown) {
  return error instanceof EmailTriageFeedbackError ? error.status : undefined;
}

export async function submitEmailTriageFeedback(userId: string, messageId: string, input: {
  reason: string; before: EmailTriageFeedbackSnapshot; after: EmailTriageFeedbackSnapshot; clientRequestId: string;
}) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 2000) throw new EmailTriageFeedbackError("Explain the correction in 3 to 2,000 characters.");
  if (!input.clientRequestId.trim() || input.clientRequestId.length > 160) throw new EmailTriageFeedbackError("A valid feedback request ID is required.");
  if (sameTriage(input.before, input.after)) throw new EmailTriageFeedbackError("Change the route, priority, signal, or due date before saving feedback.");

  const db = createSupabaseAdmin();
  const { data, error } = await db.from("email_messages").select("id,sender,subject,list_id,matched_organization_rule_id,triage_decision_evidence").eq("user_id", userId).eq("id", messageId).single();
  if (error || !data) throw new EmailTriageFeedbackError("Email message not found.", 404);
  const message = data as MessageRow;
  const cluster = feedbackCluster(message);
  const organizationEvidence = message.triage_decision_evidence as { organizationRule?: { priorityOnly?: boolean; ids?: string[] } } | null;
  const priorityRule = organizationEvidence?.organizationRule;
  const matchedOrganizationRuleId = message.matched_organization_rule_id ??
    (input.before.priority !== input.after.priority && priorityRule?.priorityOnly === true ? priorityRule.ids?.[0] : undefined);
  const inserted = await db.from("email_triage_feedback").insert({
    user_id: userId, message_id: messageId, reason, redacted_reason: redactReason(reason), before_triage: input.before, after_triage: input.after,
    sender_domain: cluster.senderDomain ?? null, list_domain: cluster.listDomain ?? null, subject_pattern: cluster.subjectPattern ?? null,
    cluster_key: cluster.key, proposal_status: "pending", matched_organization_rule_id: matchedOrganizationRuleId ?? null, updated_at: new Date().toISOString()
  }).select("*").single();
  if (inserted.error || !inserted.data) throw new Error(inserted.error?.message ?? "Could not save triage feedback.");
  const feedback = inserted.data as FeedbackRow;
  if (matchedOrganizationRuleId) {
    try {
      await recordExplicitOrganizationRuleCorrection(matchedOrganizationRuleId, db);
    } catch {
      // Feedback is the durable source of truth. Monitoring can be recomputed and
      // must not make an otherwise valid user correction fail to save.
    }
  }
  try {
    const target = correctionTarget(input.before, input.after);
    const proposal = await proposeEmailTriageRule(userId, {
      instruction: [reason, "Draft a narrow future-email rule for this correction.", "Source sender: " + message.sender, "Source subject: " + message.subject,
        "Correct destination: " + JSON.stringify(target)].join("\n"),
      target, clientRequestId: "feedback:" + feedback.id + ":" + input.clientRequestId
    });
    const { data: updated, error: updateError } = await db.from("email_triage_feedback").update({
      personal_proposal: proposal, proposal_status: "ready", proposal_error: null, updated_at: new Date().toISOString()
    }).eq("user_id", userId).eq("id", feedback.id).select("*").single();
    if (updateError || !updated) throw new Error(updateError?.message ?? "Could not save the personal proposal.");
    return mapFeedback(updated as FeedbackRow);
  } catch {
    const { data: updated } = await db.from("email_triage_feedback").update({
      proposal_status: "failed", proposal_error: "Rule drafting is temporarily unavailable.", updated_at: new Date().toISOString()
    }).eq("user_id", userId).eq("id", feedback.id).select("*").single();
    return mapFeedback((updated ?? feedback) as FeedbackRow);
  }
}

async function recordExplicitOrganizationRuleCorrection(ruleId: string, db: ReturnType<typeof createSupabaseAdmin>) {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await db.from("email_triage_feedback")
    .select("user_id,created_at")
    .eq("matched_organization_rule_id", ruleId)
    .gte("created_at", since)
    .limit(1000);
  if (error) throw new Error(error.message);
  const distinctUsers = new Set((data ?? []).map((row) => row.user_id)).size;
  const corrections = (data ?? []).length;
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    false_positive_count: corrections,
    distinct_correction_users: distinctUsers,
    last_corrected_at: now,
    updated_at: now
  };
  if (distinctUsers >= 2) {
    patch.status = "needs_review";
    patch.needs_review_at = now;
    patch.review_reason = "Two or more users explicitly corrected this rule within 30 days.";
  }
  const { error: updateError } = await db.from("email_organization_triage_rules").update(patch).eq("id", ruleId);
  if (updateError) throw new Error(updateError.message);
}

export async function listEmailTriageFeedback(userId: string, messageId: string) {
  const { data, error } = await createSupabaseAdmin().from("email_triage_feedback").select("*")
    .eq("user_id", userId).eq("message_id", messageId).order("created_at", { ascending: false }).limit(10);
  if (error) throw new Error(error.message);
  return ((data ?? []) as FeedbackRow[]).map(mapFeedback);
}

export async function approveEmailTriageFeedback(userId: string, feedbackId: string) {
  const db = createSupabaseAdmin();
  const feedback = await getFeedback(userId, feedbackId, db);
  if (feedback.proposal_status !== "ready" || !feedback.personal_proposal) throw new EmailTriageFeedbackError("This feedback does not have a rule proposal ready for approval.", 409);
  const ruleSet = await createEmailTriageRuleSet(userId, {
    target: feedback.personal_proposal.target, groups: feedback.personal_proposal.groups, originalIntent: feedback.personal_proposal.originalIntent
  }, db);
  const { data, error } = await db.from("email_triage_feedback").update({
    proposal_status: "approved", approved_rule_set_id: ruleSet.id, updated_at: new Date().toISOString()
  }).eq("user_id", userId).eq("id", feedbackId).select("*").single();
  if (error || !data) throw new Error(error?.message ?? "Could not approve triage feedback.");
  return { feedback: mapFeedback(data as FeedbackRow), ruleSet };
}

export async function dismissEmailTriageFeedback(userId: string, feedbackId: string) {
  const db = createSupabaseAdmin();
  await getFeedback(userId, feedbackId, db);
  const { data, error } = await db.from("email_triage_feedback").update({
    proposal_status: "dismissed", updated_at: new Date().toISOString()
  }).eq("user_id", userId).eq("id", feedbackId).select("*").single();
  if (error || !data) throw new Error(error?.message ?? "Could not dismiss triage feedback.");
  return mapFeedback(data as FeedbackRow);
}

export async function listAdminEmailTriageFeedbackClusters(): Promise<AdminEmailTriageFeedbackOverview> {
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const db = createSupabaseAdmin();
  const [feedbackResult, analysisResult] = await Promise.all([
    db.from("email_triage_feedback")
      .select("user_id,cluster_key,sender_domain,list_domain,subject_pattern,redacted_reason,before_triage,after_triage,created_at")
      .gte("created_at", since).order("created_at", { ascending: false }).limit(1000),
    db.from("email_triage_feedback_cluster_analyses")
      .select("cluster_key,feedback_count,user_count,analysis,proposed_organization_rule_id,created_at")
      .gte("created_at", since).order("created_at", { ascending: false }).limit(1000)
  ]);
  if (feedbackResult.error) throw new Error(feedbackResult.error.message);
  if (analysisResult.error) throw new Error(analysisResult.error.message);

  const latestAnalysis = new Map<string, FeedbackAnalysisRow>();
  for (const row of (analysisResult.data ?? []) as FeedbackAnalysisRow[]) {
    if (!latestAnalysis.has(row.cluster_key)) latestAnalysis.set(row.cluster_key, row);
  }

  const grouped = new Map<string, {
    users: Set<string>;
    reasons: string[];
    before: EmailTriageFeedbackSnapshot[];
    after: EmailTriageFeedbackSnapshot[];
    senderDomain?: string;
    listDomain?: string;
    subjectPattern?: string;
    lastFeedbackAt?: string;
  }>();
  for (const row of (feedbackResult.data ?? []) as AdminFeedbackRow[]) {
    const current = grouped.get(row.cluster_key) ?? { users: new Set<string>(), reasons: [], before: [], after: [] };
    current.users.add(row.user_id);
    current.reasons.push(row.redacted_reason);
    current.before.push(row.before_triage);
    current.after.push(row.after_triage);
    current.senderDomain ||= row.sender_domain ?? undefined;
    current.listDomain ||= row.list_domain ?? undefined;
    current.subjectPattern ||= row.subject_pattern ?? undefined;
    if (row.created_at && (!current.lastFeedbackAt || row.created_at > current.lastFeedbackAt)) current.lastFeedbackAt = row.created_at;
    grouped.set(row.cluster_key, current);
  }

  const clusters = Array.from(grouped.entries()).map(([key, value]): AdminEmailTriageFeedbackCluster => {
    const feedbackCount = value.reasons.length;
    const userCount = value.users.size;
    const eligibleForSystemAnalysis = userCount >= 3;
    const analysis = latestAnalysis.get(key);
    const analysisIsStale = !analysis
      || analysis.feedback_count !== feedbackCount
      || analysis.user_count !== userCount
      || Boolean(value.lastFeedbackAt && analysis.created_at && value.lastFeedbackAt > analysis.created_at);
    const analysisStatus = !eligibleForSystemAnalysis
      ? "below_threshold"
      : analysisIsStale
        ? "needs_analysis"
        : analysis?.proposed_organization_rule_id
          ? "proposal_ready"
          : "recommendation_only";
    const latestAnalysisSummary = typeof analysis?.analysis?.summary === "string" ? analysis.analysis.summary : undefined;
    return {
      key,
      feedbackCount,
      userCount,
      senderDomain: value.senderDomain,
      listDomain: value.listDomain,
      subjectPattern: value.subjectPattern,
      reasons: Array.from(new Set(value.reasons)).slice(0, 5),
      before: value.before.slice(0, 10),
      after: value.after.slice(0, 10),
      lastFeedbackAt: value.lastFeedbackAt,
      eligibleForSystemAnalysis,
      analysisStatus,
      latestAnalysisSummary,
      latestAnalysisAt: analysis?.created_at,
      proposalId: analysis?.proposed_organization_rule_id ?? undefined
    };
  }).sort((left, right) =>
    Number(right.eligibleForSystemAnalysis) - Number(left.eligibleForSystemAnalysis)
    || right.feedbackCount - left.feedbackCount
    || right.userCount - left.userCount
    || (right.lastFeedbackAt ?? "").localeCompare(left.lastFeedbackAt ?? "")
  );

  const observedPatterns = await listAdminObservedTriagePatterns(db, since);
  return {
    clusters,
    observedPatterns,
    summary: {
      feedbackCount: (feedbackResult.data ?? []).length,
      patternCount: clusters.length,
      eligiblePatternCount: clusters.filter((cluster) => cluster.eligibleForSystemAnalysis).length,
      needsAnalysisCount: clusters.filter((cluster) => cluster.analysisStatus === "needs_analysis").length,
      proposalReadyCount: clusters.filter((cluster) => cluster.analysisStatus === "proposal_ready").length
    }
  };
}

function mapFeedback(row: FeedbackRow): EmailTriageFeedback {
  return { id: row.id, messageId: row.message_id, reason: row.reason, before: row.before_triage, after: row.after_triage, status: row.proposal_status,
    ...(row.personal_proposal ? { proposal: row.personal_proposal } : {}), ...(row.proposal_error ? { error: row.proposal_error } : {}),
    createdAt: row.created_at, updatedAt: row.updated_at };
}
async function getFeedback(userId: string, feedbackId: string, db: ReturnType<typeof createSupabaseAdmin>) {
  const { data, error } = await db.from("email_triage_feedback").select("*").eq("user_id", userId).eq("id", feedbackId).single();
  if (error || !data) throw new EmailTriageFeedbackError("Triage feedback not found.", 404);
  return data as FeedbackRow;
}
function sameTriage(left: EmailTriageFeedbackSnapshot, right: EmailTriageFeedbackSnapshot) {
  return left.queue === right.queue && left.priority === right.priority && left.disposition === right.disposition && left.dueAt === right.dueAt && left.flags.join(",") === right.flags.join(",");
}
function correctionTarget(before: EmailTriageFeedbackSnapshot, after: EmailTriageFeedbackSnapshot): Extract<EmailTriageRuleTarget, { kind: "workflow" | "priority" }> {
  if (before.priority !== after.priority && sameTriage(before, { ...after, priority: before.priority })) {
    return { kind: "priority", priority: after.priority };
  }
  return workflowTarget(after);
}
function workflowTarget(snapshot: Pick<EmailTriageFeedbackSnapshot, "queue" | "disposition">) {
  return { kind: "workflow", view: mailStatusFor(snapshot) } as const;
}

function readObservedSnapshot(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const queue = normalizeTriageQueue(row.triage_queue ?? row.queue);
  const disposition = normalizeStoredDisposition(row.triage_disposition ?? row.disposition ?? "inbox");
  if (!queue || !disposition) return undefined;
  const dueAt = row.triage_due_at ?? row.due_at ?? row.dueAt;
  return {
    queue, disposition,
    priority: normalizeTriagePriority(row.triage_priority ?? row.priority),
    flags: normalizeTriageFlags(row.triage_flags ?? row.flags).sort(),
    dueAt: typeof dueAt === "string" ? dueAt : undefined
  };
}
function feedbackCluster(message: MessageRow) {
  const senderDomain = domainFromAddress(message.sender); const listDomain = domainFromListId(message.list_id); const subjectPattern = normalizedSubject(message.subject);
  const key = [senderDomain ? "sender:" + senderDomain : "", listDomain ? "list:" + listDomain : "", subjectPattern ? "subject:" + subjectPattern : ""].filter(Boolean).join("|") || "unclassified";
  return { key, senderDomain, listDomain, subjectPattern };
}
function domainFromAddress(value: string) { const address = value.match(/<([^>]+)>/)?.[1] ?? value; const domain = address.split("@")[1]?.trim().toLowerCase(); return domain && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain) ? domain : undefined; }
function domainFromListId(value?: string | null) { const inner = value?.match(/<([^>]+)>/)?.[1] ?? value ?? ""; const parts = inner.split("."); return parts.length >= 2 ? parts.slice(-2).join(".").toLowerCase() : undefined; }
function normalizedSubject(subject: string) { const value = subject.toLowerCase().replace(/\b(?:re|fw|fwd):\s*/g, "").replace(/\b\d+\b/g, "#").replace(/[^a-z0-9# ]+/g, " ").replace(/\s+/g, " ").trim(); return value.slice(0, 160) || undefined; }
function redactReason(reason: string) { return reason.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]").replace(/https?:\/\/\S+/gi, "[link]").replace(/\b\d{5,}\b/g, "[number]").slice(0, 500); }


export async function analyzeAdminEmailTriageFeedbackCluster(adminUserId: string, clusterKey: string) {
  const cluster = (await listAdminEmailTriageFeedbackClusters()).clusters.find((item) => item.key === clusterKey);
  if (!cluster || !cluster.eligibleForSystemAnalysis) {
    throw new EmailTriageFeedbackError("A pattern needs feedback from at least three users before it can be analyzed.", 409);
  }
  return analyzeAdminEmailTriageFeedbackClusterData(adminUserId, cluster);
}

export async function analyzeAdminEmailTriageFeedbackBatch(adminUserId: string): Promise<AdminEmailTriageFeedbackBatchResult> {
  const overview = await listAdminEmailTriageFeedbackClusters();
  const candidates = overview.clusters
    .filter((cluster) => cluster.eligibleForSystemAnalysis && cluster.analysisStatus === "needs_analysis")
    .slice(0, 10);
  const results: AdminEmailTriageFeedbackBatchResult["results"] = [];
  for (const cluster of candidates) {
    try {
      const analyzed = await analyzeAdminEmailTriageFeedbackClusterData(adminUserId, cluster);
      results.push({
        clusterKey: cluster.key,
        ok: true,
        classification: analyzed.classification,
        proposal: analyzed.proposal,
        organizationRule: analyzed.organizationRule
      });
    } catch {
      results.push({ clusterKey: cluster.key, ok: false, error: "Analysis failed. Retry this pattern." });
    }
  }
  return {
    requestedCount: candidates.length,
    analyzedCount: results.filter((result) => result.ok).length,
    failedCount: results.filter((result) => !result.ok).length,
    proposalCount: results.filter((result) => Boolean(result.organizationRule)).length,
    recommendationCount: results.filter((result) => result.ok && !result.organizationRule).length,
    results
  };
}

async function analyzeAdminEmailTriageFeedbackClusterData(adminUserId: string, cluster: AdminEmailTriageFeedbackCluster) {
  const after = mostCommonSnapshot(cluster.after);
  const targets = cluster.after.map((snapshot, index) =>
    cluster.before[index] ? correctionTarget(cluster.before[index], snapshot) : workflowTarget(snapshot)
  );
  const priorityTargets = targets.filter((candidate) => candidate.kind === "priority");
  const priority = priorityTargets[0]?.priority;
  const agreesOnPriority = priority && targets.length === cluster.feedbackCount
    && priorityTargets.length === targets.length
    && priorityTargets.every((candidate) => candidate.priority === priority);
  const target = agreesOnPriority ? { kind: "priority", priority } as const : workflowTarget(after);
  const redactedReasonDigest = cluster.reasons.join(" | ").slice(0, 800);
  const analysisFingerprint = createHash("sha256")
    .update(cluster.key + ":" + cluster.feedbackCount + ":" + cluster.userCount)
    .digest("hex")
    .slice(0, 24);
  const proposal = await proposeEmailTriageRule(adminUserId, {
    instruction: [
      "Analyze this redacted cross-user triage feedback pattern. Classify it as system-generic or user/category-specific. Return a narrow safe rule only when the pattern is clear.",
      "Sender domain: " + (cluster.senderDomain ?? "not available"),
      "List domain: " + (cluster.listDomain ?? "not available"),
      "Subject pattern: " + (cluster.subjectPattern ?? "not available"),
      "Reasons: " + redactedReasonDigest,
      "Corrected target: " + JSON.stringify(target)
    ].join("\n"),
    target,
    clientRequestId: "admin-feedback:" + analysisFingerprint
  });
  const organizationInput = priorityTargets.length && !agreesOnPriority
    ? undefined
    : organizationRuleInput(proposal, target, after, cluster);
  const classification = organizationInput ? "system_generic" as const : "user_or_category_specific" as const;
  const db = createSupabaseAdmin();
  const organizationRule = organizationInput ? await createOrganizationTriageRuleDraft(adminUserId, organizationInput, db) : undefined;
  const { error } = await db.from("email_triage_feedback_cluster_analyses").insert({
    cluster_key: cluster.key,
    analyzed_by_admin: adminUserId,
    feedback_count: cluster.feedbackCount,
    user_count: cluster.userCount,
    analysis: { summary: proposal.summary, warnings: proposal.warnings, proposal, classification },
    proposed_organization_rule_id: organizationRule?.id ?? null
  });
  if (error) throw new Error(error.message);
  return { cluster, proposal, organizationRule, classification };
}

function mostCommonSnapshot(values: EmailTriageFeedbackSnapshot[]) {
  const counts = new Map<string, number>(); const snapshots = new Map<string, EmailTriageFeedbackSnapshot>();
  for (const value of values) { const key = JSON.stringify(value); snapshots.set(key, value); counts.set(key, (counts.get(key) ?? 0) + 1); }
  const key = Array.from(counts.entries()).sort((left, right) => right[1] - left[1])[0]?.[0];
  return (key ? snapshots.get(key) : undefined) ?? values[0];
}

function organizationRuleInput(
  proposal: EmailTriageRuleProposal,
  target: ReturnType<typeof correctionTarget>,
  snapshot: EmailTriageFeedbackSnapshot,
  cluster: AdminEmailTriageFeedbackCluster
) {
  if (target.kind === "workflow" && !["suggestions", "important", "waiting", "fyi"].includes(target.view)) return undefined;
  const supportedMatchTypes = new Set([
    "authenticated_sender", "authenticated_domain", "list_id", "subject_contains", "text_contains"
  ]);
  if (!proposal.groups.length || proposal.groups.some((group) =>
    !group.conditions.length || group.conditions.some((condition) => !supportedMatchTypes.has(condition.matchType))
  )) return undefined;
  const groups = proposal.groups.map((group) => ({ conditions: group.conditions }));
  return {
    intent: proposal.originalIntent || proposal.summary,
    groups,
    effect: target.kind === "priority" ? { priority: target.priority } : {
      workflow: target.view as "suggestions" | "important" | "waiting" | "fyi", priority: snapshot.priority
    },
    source: "reported_feedback" as const,
    evidenceCount: cluster.feedbackCount,
    redactedExamples: cluster.reasons
  };
}

async function listAdminObservedTriagePatterns(
  db: ReturnType<typeof createSupabaseAdmin>,
  since: string
): Promise<AdminEmailTriageObservedPattern[]> {
  const { data: events, error } = await db.from("email_triage_events")
    .select("user_id,message_id,before_json,after_json,created_at")
    .eq("actor", "user")
    .in("event_type", ["corrected", "queue_changed", "priority_changed"])
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(2000);
  if (error) throw new Error(error.message);
  const messageIds = Array.from(new Set((events ?? []).map((event) => event.message_id).filter(Boolean)));
  const byId = new Map<string, Record<string, unknown>>();
  // PostgREST encodes the UUID filter in the URL, so bound each request.
  const messageBatchSize = 100;
  for (let offset = 0; offset < messageIds.length; offset += messageBatchSize) {
    const { data: messages, error: messageError } = await db.from("email_messages")
      .select("id,sender,normalized_from_email,dkim_domain,spf_result,dmarc_result,list_id,subject")
      .in("id", messageIds.slice(offset, offset + messageBatchSize));
    if (messageError) throw new Error(messageError.message);
    for (const message of messages ?? []) {
      byId.set(message.id, message);
    }
  }
  const grouped = new Map<string, {
    users: Set<string>; count: number; condition: { matchType: "authenticated_domain" | "list_id" | "subject_contains"; matchValue: string };
    target: EmailTriageRuleTarget; examples: Set<string>; last?: string;
  }>();
  for (const event of events ?? []) {
    const message = byId.get(event.message_id);
    const after = readObservedSnapshot(event.after_json);
    if (!message || !after) continue;
    const before = readObservedSnapshot(event.before_json);
    const target = before?.priority && after.priority
      ? correctionTarget({ ...before, priority: before.priority }, { ...after, priority: after.priority })
      : workflowTarget(after);
    if (target.kind === "workflow" && !["suggestions", "important", "waiting", "fyi"].includes(target.view)) continue;
    const condition = observedCondition(message);
    if (!condition) continue;
    const effectKey = target.kind === "priority" ? "priority:" + target.priority : target.view;
    const key = condition.matchType + ":" + condition.matchValue + "->" + effectKey;
    const current = grouped.get(key) ?? { users: new Set<string>(), count: 0, condition, target, examples: new Set<string>(), last: undefined };
    current.users.add(event.user_id); current.count += 1;
    current.examples.add(condition.matchType === "authenticated_domain" ? "Authenticated @" + condition.matchValue : condition.matchValue);
    if (event.created_at && (!current.last || event.created_at > current.last)) current.last = event.created_at;
    grouped.set(key, current);
  }
  return Array.from(grouped.entries())
    .filter(([, value]) => value.users.size >= 3 && value.count >= 5)
    .map(([key, value]) => ({
      key, eventCount: value.count, userCount: value.users.size,
      pattern: conditionLabel(value.condition), likelyCorrection: targetLabel(value.target),
      condition: value.condition, target: value.target, redactedExamples: Array.from(value.examples).slice(0, 5),
      lastObservedAt: value.last
    }))
    .sort((left, right) => right.eventCount - left.eventCount);
}
function observedCondition(message: Record<string, unknown>) {
  const listId = typeof message.list_id === "string" ? message.list_id.trim().toLowerCase().replace(/^<|>$/g, "") : "";
  if (listId) return { matchType: "list_id" as const, matchValue: listId };
  const authenticated = String(message.dmarc_result ?? "").toLowerCase() === "pass"
    || String(message.spf_result ?? "").toLowerCase() === "pass" || Boolean(message.dkim_domain);
  const sender = String(message.normalized_from_email ?? message.sender ?? "");
  const domain = String(message.dkim_domain ?? domainFromAddress(sender) ?? "").toLowerCase();
  if (authenticated && domain) return { matchType: "authenticated_domain" as const, matchValue: domain };
  const subject = normalizedSubject(String(message.subject ?? ""));
  return subject ? { matchType: "subject_contains" as const, matchValue: subject } : undefined;
}
function conditionLabel(condition: { matchType: string; matchValue: string }) {
  return (condition.matchType === "list_id" ? "Mailing list " : condition.matchType === "authenticated_domain" ? "Authenticated domain " : "Subject contains ") + condition.matchValue;
}
function targetLabel(target: EmailTriageRuleTarget) {
  if (target.kind === "priority") return "Set priority to " + target.priority;
  return target.kind === "workflow" ? "Route to " + target.view : "Personal recommendation only";
}
