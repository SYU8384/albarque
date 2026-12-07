import { createHash, randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveAgentInvocation } from "./agent-invocation";
import {
  compileCandidateResearchQuery,
  compileOutreachQueries,
  normalizeOutreachBrief,
  normalizePublicBusinessEmail,
  opportunityScoutLimits,
  type OutreachBriefInput,
  type OutreachCandidate,
  type OutreachClaim,
  type OutreachEvidence,
  type OutreachRun,
  type StructuredOutreachBrief,
} from "@/lib/opportunity-scout";
import { createStandaloneEmailDraft } from "./email-drafts";
import { recordAgentUsageEvent } from "./agent-usage";
import { createSupabaseAdmin } from "./supabase-admin";

type Db = SupabaseClient;
type JsonRecord = Record<string, unknown>;

class OpportunityScoutNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpportunityScoutNotFoundError";
  }
}

class OpportunityScoutConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpportunityScoutConflictError";
  }
}

class OpportunityScoutPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpportunityScoutPolicyError";
  }
}

class OpportunityScoutValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpportunityScoutValidationError";
  }
}

export function opportunityScoutStoreError(error: unknown) {
  if (error instanceof OpportunityScoutValidationError) return { status: 400, body: { error: error.message } };
  if (error instanceof OpportunityScoutNotFoundError) return { status: 404, body: { error: error.message } };
  if (error instanceof OpportunityScoutConflictError) return { status: 409, body: { error: error.message } };
  if (error instanceof OpportunityScoutPolicyError) return { status: 422, body: { error: error.message, policyBlocked: true } };
  return undefined;
}

export async function listOutreachBriefs(userId: string, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.from("outreach_briefs").select("*").eq("user_id", userId).order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map(mapBriefRow);
}

export async function createOutreachBrief(userId: string, input: OutreachBriefInput, db: Db = createSupabaseAdmin()) {
  const structured = await structureOutreachBrief(userId, input);
  const { data, error } = await db.from("outreach_briefs").insert(briefInsert(userId, structured)).select("*").single();
  if (error || !data) throw new Error(error?.message ?? "Could not create outreach brief.");
  return mapBriefRow(data as JsonRecord);
}

export async function updateOutreachBrief(userId: string, briefId: string, input: OutreachBriefInput, db: Db = createSupabaseAdmin()) {
  const existing = await requireBriefRow(userId, briefId, db);
  const structured = validateOutreachBrief(input);
  const { data, error } = await db.from("outreach_briefs").update({
    ...briefInsert(userId, structured),
    version: Number(existing.version ?? 1) + 1,
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId).eq("id", briefId).select("*").single();
  if (error || !data) throw new Error(error?.message ?? "Could not update outreach brief.");
  return mapBriefRow(data as JsonRecord);
}

export async function deleteOutreachBrief(userId: string, briefId: string, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.from("outreach_briefs").delete().eq("user_id", userId).eq("id", briefId).select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new OpportunityScoutNotFoundError("Outreach brief not found.");
}

export async function startOutreachRun(userId: string, briefId: string, idempotencyKey: string, db: Db = createSupabaseAdmin()) {
  const briefRow = await requireBriefRow(userId, briefId, db);
  const brief = mapBriefRow(briefRow);
  let queries: ReturnType<typeof compileOutreachQueries>;
  try {
    queries = compileOutreachQueries(brief);
  } catch (error) {
    throw new OpportunityScoutValidationError(error instanceof Error ? error.message : "The outreach brief cannot be researched safely.");
  }
  const key = cleanIdempotencyKey(idempotencyKey);
  const deadlineAt = new Date(Date.now() + opportunityScoutLimits.runMinutes * 60_000).toISOString();
  const { data: inserted, error } = await db.from("outreach_research_runs").insert({
    user_id: userId,
    brief_id: briefId,
    brief_version: Number(briefRow.version ?? 1),
    status: "running",
    idempotency_key: key,
    deadline_at: deadlineAt,
    search_limit: opportunityScoutLimits.searches,
    fetch_limit: opportunityScoutLimits.fetches,
    raw_prospect_limit: opportunityScoutLimits.rawProspects,
    target_count: opportunityScoutLimits.targetCandidates,
    started_at: new Date().toISOString(),
  }).select("*").maybeSingle();

  if (error) {
    if (error.code === "23505") {
      const { data: existing, error: existingError } = await db.from("outreach_research_runs").select("*")
        .eq("user_id", userId).eq("idempotency_key", key).maybeSingle();
      if (existingError) throw new Error(existingError.message);
      if (existing) return { run: mapRunRow(existing as JsonRecord, []), created: false };
      throw new OpportunityScoutConflictError("An outreach research run is already active. Wait for it to finish or cancel it before starting another.");
    }
    throw new Error(error.message);
  }
  if (!inserted) throw new Error("Could not create outreach research run.");
  const runId = String((inserted as JsonRecord).id);
  const audits = queries.map((query) => ({
    user_id: userId,
    run_id: runId,
    query_text: query.query,
    compiler_version: "outreach_query_v1",
    included_fields: query.includedFields,
    redacted_fields: query.redactedFields,
  }));
  const workItems = queries.map((query, index) => ({
    user_id: userId,
    run_id: runId,
    kind: "search",
    status: "pending",
    idempotency_key: workKey("search", `${index}:${query.query}`),
    input_json: { query: query.query },
    max_attempts: opportunityScoutLimits.transientRetries + 1,
  }));
  const [auditResult, workResult] = await Promise.all([
    db.from("outreach_query_audits").insert(audits),
    db.from("outreach_work_items").insert(workItems),
  ]);
  if (auditResult.error || workResult.error) {
    await db.from("outreach_research_runs").update({ status: "failed", shortfall_reason: "Run initialization failed.", completed_at: new Date().toISOString() }).eq("id", runId).eq("user_id", userId);
    throw new Error(auditResult.error?.message ?? workResult.error?.message ?? "Could not initialize outreach research work.");
  }
  return { run: mapRunRow(inserted as JsonRecord, []), created: true };
}

export async function getOutreachRun(userId: string, runId: string, db: Db = createSupabaseAdmin()): Promise<OutreachRun> {
  const { data: run, error } = await db.from("outreach_research_runs").select("*").eq("user_id", userId).eq("id", runId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!run) throw new OpportunityScoutNotFoundError("Outreach research run not found.");
  const candidateResult = await db.from("outreach_candidates").select("*").eq("user_id", userId).eq("run_id", runId);
  if (candidateResult.error) throw new Error(candidateResult.error.message);
  const candidateRows = (candidateResult.data ?? []) as JsonRecord[];
  if (!candidateRows.length) return mapRunRow(run as JsonRecord, []);
  const candidateIdList = candidateRows.map((row) => String(row.id));
  const [claimResult, evidenceResult] = await Promise.all([
    db.from("outreach_candidate_claims").select("*").eq("user_id", userId).in("candidate_id", candidateIdList),
    db.from("outreach_candidate_evidence").select("*").eq("user_id", userId).in("candidate_id", candidateIdList),
  ]);
  const firstError = claimResult.error ?? evidenceResult.error;
  if (firstError) throw new Error(firstError.message);
  const claimRows = (claimResult.data ?? []) as JsonRecord[];
  let links: JsonRecord[] = [];
  if (claimRows.length) {
    const linkResult = await db.from("outreach_candidate_claim_evidence").select("*").eq("user_id", userId).in("claim_id", claimRows.map((row) => String(row.id)));
    if (linkResult.error) throw new Error(linkResult.error.message);
    links = (linkResult.data ?? []) as JsonRecord[];
  }
  const candidateIds = new Set(candidateRows.map((row) => String(row.id)));
  const evidenceByCandidate = groupByCandidate((evidenceResult.data ?? []) as JsonRecord[], candidateIds);
  const claimsByCandidate = groupClaims(claimRows, links, candidateIds);
  const candidates = candidateRows.map((row) => mapCandidateRow(row, evidenceByCandidate.get(String(row.id)) ?? [], claimsByCandidate.get(String(row.id)) ?? []));
  candidates.sort((left, right) => fitRank(left.fit) - fitRank(right.fit) || readinessRank(left) - readinessRank(right) || left.displayName.localeCompare(right.displayName));
  return mapRunRow(run as JsonRecord, candidates);
}

export async function cancelOutreachRun(userId: string, runId: string, db: Db = createSupabaseAdmin()) {
  const now = new Date().toISOString();
  const { data, error } = await db.from("outreach_research_runs").update({ status: "cancel_requested", updated_at: now })
    .eq("user_id", userId).eq("id", runId).in("status", ["queued", "running"]).select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new OpportunityScoutConflictError("Only a queued or running research run can be cancelled.");
  await db.from("outreach_work_items").update({ status: "cancelled", completed_at: now, updated_at: now })
    .eq("user_id", userId).eq("run_id", runId).eq("status", "pending");
  return { id: runId, status: "cancel_requested" as const };
}

export async function rejectOutreachCandidate(userId: string, candidateId: string, reason?: string, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.from("outreach_candidates").update({
    status: "rejected",
    rejection_reason: reason?.trim().slice(0, 500) || "Not a fit",
    rejected_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId).eq("id", candidateId).eq("status", "staged").select("id,status").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new OpportunityScoutConflictError("Only a staged candidate can be rejected.");
  return data;
}

export async function shortlistOutreachCandidate(userId: string, candidateId: string, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.rpc("om_shortlist_outreach_candidate", { p_user_id: userId, p_candidate_id: candidateId });
  if (error) {
    if (error.message.includes("OUTREACH_CANDIDATE_NOT_FOUND")) throw new OpportunityScoutNotFoundError("Outreach candidate not found.");
    if (error.message.includes("OUTREACH_CANDIDATE_REJECTED")) throw new OpportunityScoutConflictError("Rejected candidates cannot be shortlisted.");
    throw new Error(error.message);
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error("Could not shortlist outreach candidate.");
  return { candidateId: String(row.candidate_id), contactId: String(row.contact_id), opportunityId: String(row.opportunity_id) };
}

export async function researchOutreachCandidateMore(userId: string, candidateId: string, db: Db = createSupabaseAdmin()) {
  const candidate = await requireCandidateRow(userId, candidateId, db);
  if (candidate.status !== "staged") throw new OpportunityScoutConflictError("Only staged candidates can be researched further.");
  const { data: run, error: runError } = await db.from("outreach_research_runs").select("status,deadline_at,search_limit")
    .eq("user_id", userId).eq("id", candidate.run_id).maybeSingle();
  if (runError) throw new Error(runError.message);
  if (!run) throw new OpportunityScoutNotFoundError("Outreach research run not found.");
  if (["cancel_requested", "cancelled", "failed"].includes(String((run as JsonRecord).status))) {
    throw new OpportunityScoutConflictError("This research run is no longer available for additional research.");
  }
  if (new Date(String((run as JsonRecord).deadline_at)).valueOf() <= Date.now()) {
    throw new OpportunityScoutConflictError("The 12-minute research window has ended. Start a new run to continue.");
  }
  const { count, error: countError } = await db.from("outreach_work_items").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("run_id", candidate.run_id).eq("kind", "search");
  if (countError) throw new Error(countError.message);
  if ((count ?? 0) >= Number((run as JsonRecord).search_limit ?? opportunityScoutLimits.searches)) {
    throw new OpportunityScoutConflictError("The research run has reached its 20-search limit.");
  }
  let query: string;
  try {
    query = compileCandidateResearchQuery(String(candidate.display_name), candidate.website_url ? String(candidate.website_url) : null);
  } catch (error) {
    throw new OpportunityScoutValidationError(error instanceof Error ? error.message : "The candidate cannot be researched safely.");
  }
  const { error: auditError } = await db.from("outreach_query_audits").insert({
    user_id: userId,
    run_id: candidate.run_id,
    query_text: query,
    compiler_version: "outreach_candidate_query_v1",
    included_fields: ["candidate display name", ...(candidate.website_url ? ["candidate public website domain"] : [])],
    redacted_fields: [],
  });
  if (auditError) throw new Error(auditError.message);
  const idempotencyKey = workKey("search", `${candidateId}:${query}:${randomUUID()}`);
  const { data, error } = await db.from("outreach_work_items").insert({
    user_id: userId,
    run_id: candidate.run_id,
    kind: "search",
    status: "pending",
    idempotency_key: idempotencyKey,
    input_json: { query, focusCandidateId: candidateId },
    max_attempts: opportunityScoutLimits.transientRetries + 1,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not queue more candidate research.");
  const { error: resumeError } = await db.from("outreach_research_runs").update({
    status: "running",
    completed_at: null,
    shortfall_reason: null,
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId).eq("id", candidate.run_id);
  if (resumeError) throw new Error(resumeError.message);
  return { workItemId: String((data as JsonRecord).id), runId: String(candidate.run_id) };
}

export async function recordCandidateJurisdictionReview(userId: string, candidateId: string, input: {
  jurisdictionCode: string;
  status: "established" | "unknown" | "blocked";
  sourceUrl?: string | null;
  evidenceNote?: string;
}, db: Db = createSupabaseAdmin()) {
  const jurisdictionCode = input.jurisdictionCode.trim().toUpperCase().slice(0, 32);
  if (!jurisdictionCode) throw new OpportunityScoutPolicyError("Jurisdiction code is required.");
  const { data, error } = await db.rpc("om_record_outreach_jurisdiction_determination", {
    p_user_id: userId,
    p_candidate_id: candidateId,
    p_jurisdiction_code: jurisdictionCode,
    p_status: input.status,
    p_source_url: input.sourceUrl?.trim() || "",
    p_evidence_note: input.evidenceNote?.trim().slice(0, 2000) || "Authenticated creator review.",
  });
  if (error) {
    if (error.message.includes("OUTREACH_CANDIDATE_NOT_FOUND")) throw new OpportunityScoutNotFoundError("Outreach candidate not found.");
    throw new Error(error.message);
  }
  return Array.isArray(data) ? data[0] : data;
}

export async function createOutreachCandidateDraft(userId: string, candidateId: string, db: Db = createSupabaseAdmin()) {
  const candidate = await requireCandidateRow(userId, candidateId, db);
  if (candidate.status !== "shortlisted") throw new OpportunityScoutPolicyError("Shortlist the candidate before drafting outreach.");
  const email = normalizePublicBusinessEmail(candidate.public_business_email);
  if (!email || candidate.contact_readiness !== "outreach_ready") throw new OpportunityScoutPolicyError("A verified public business email is required before drafting.");
  const policy = await requireDraftPolicy(userId, candidateId, email, db);
  const { data: run, error: runError } = await db.from("outreach_research_runs").select("brief_id").eq("user_id", userId).eq("id", candidate.run_id).maybeSingle();
  if (runError) throw new Error(runError.message);
  if (!run) throw new OpportunityScoutNotFoundError("Outreach run not found.");
  const brief = mapBriefRow(await requireBriefRow(userId, String((run as JsonRecord).brief_id), db));
  const fullCandidate = (await getOutreachRun(userId, String(candidate.run_id), db)).candidates.find((item) => item.id === candidateId);
  if (!fullCandidate) throw new OpportunityScoutNotFoundError("Outreach candidate not found.");

  const draftContent = await generateOutreachDraft(userId, brief, fullCandidate, policy);
  const body = ensureComplianceFooter(draftContent.body, policy.postalAddress, policy.optOutText);
  return createStandaloneEmailDraft({
    userId,
    toEmail: email,
    subject: draftContent.subject,
    body,
    outreachCandidateId: candidateId,
    outreachOpportunityId: optionalString(candidate.opportunity_id),
  });
}

async function structureOutreachBrief(userId: string, input: OutreachBriefInput): Promise<StructuredOutreachBrief> {
  const normalized = validateOutreachBrief(input);
  if (normalized.structuringStatus === "structured") return normalized;
  const invocation = await resolveAgentInvocation(userId);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await invocation.run({
      mode: "structure_outreach_brief",
      userMessage: input.rawRequest,
      outreachBriefInput: { rawRequest: input.rawRequest },
    }, {
      abortSignal: controller.signal,
      disableTools: true,
      idempotencyKey: workKey("brief", input.rawRequest),
    });
    await recordAgentUsageEvent({ userId, mode: "structure_outreach_brief", source: "outreach", response });
    if (!response.outreachBrief) return normalized;
    return normalizeOutreachBrief({ ...response.outreachBrief, rawRequest: input.rawRequest, title: response.outreachBrief.title ?? input.title });
  } catch (error) {
    await recordAgentUsageEvent({ userId, mode: "structure_outreach_brief", source: "outreach", success: false, errorClass: error instanceof Error ? error.name : "runtime_error" });
    return normalized;
  } finally {
    clearTimeout(timeout);
  }
}

async function generateOutreachDraft(userId: string, brief: StructuredOutreachBrief, candidate: OutreachCandidate, policy: {
  jurisdictionCode: string;
  senderIdentity: string;
  postalAddress: string;
  optOutText: string;
}) {
  const invocation = await resolveAgentInvocation(userId);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await invocation.run({
      mode: "draft_outreach_email",
      userMessage: `Draft outreach to ${candidate.displayName}.`,
      outreachDraftInput: { brief, candidate, ...policy },
    }, {
      abortSignal: controller.signal,
      disableTools: true,
      idempotencyKey: workKey("draft", candidate.id),
    });
    if (!response.outreachDraft) throw new OpportunityScoutConflictError("OpenClaw could not produce a safe outreach draft. Try again.");
    await recordAgentUsageEvent({ userId, mode: "draft_outreach_email", source: "outreach", contextIds: { candidateId: candidate.id, runId: candidate.runId }, response });
    return response.outreachDraft;
  } catch (error) {
    await recordAgentUsageEvent({ userId, mode: "draft_outreach_email", source: "outreach", contextIds: { candidateId: candidate.id, runId: candidate.runId }, success: false, errorClass: error instanceof Error ? error.name : "runtime_error" });
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function validateOutreachBrief(input: OutreachBriefInput) {
  try {
    return normalizeOutreachBrief(input);
  } catch (error) {
    throw new OpportunityScoutValidationError(error instanceof Error ? error.message : "The outreach brief is invalid.");
  }
}

async function requireDraftPolicy(userId: string, candidateId: string, email: string, db: Db) {
  const { data: determinations, error } = await db.from("outreach_jurisdiction_determinations").select("*")
    .eq("user_id", userId).eq("candidate_id", candidateId).eq("status", "established").order("determined_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const determination = (determinations?.[0] ?? null) as JsonRecord | null;
  if (!determination || !["authoritative_public", "human_review"].includes(String(determination.basis))) {
    throw new OpportunityScoutPolicyError("Establish the recipient jurisdiction from an authoritative public source or authenticated human review before drafting.");
  }
  const { data: policy, error: policyError } = await db.from("outreach_jurisdiction_policies").select("*")
    .eq("user_id", userId).eq("jurisdiction_code", determination.jurisdiction_code).eq("status", "approved").maybeSingle();
  if (policyError) throw new Error(policyError.message);
  if (!policy) throw new OpportunityScoutPolicyError("Outbound policy for this jurisdiction is not approved yet.");
  const domain = email.split("@")[1];
  const { data: suppressions, error: suppressionError } = await db.from("outreach_suppressions").select("scope_type,normalized_value,expires_at")
    .eq("user_id", userId).eq("active", true);
  if (suppressionError) throw new Error(suppressionError.message);
  const now = Date.now();
  const suppressed = ((suppressions ?? []) as JsonRecord[]).some((row) => {
    const expiresAt = optionalString(row.expires_at);
    if (expiresAt && new Date(expiresAt).valueOf() <= now) return false;
    return (row.scope_type === "address" && row.normalized_value === email) || (row.scope_type === "domain" && row.normalized_value === domain);
  });
  if (suppressed) throw new OpportunityScoutPolicyError("This recipient is suppressed from outreach.");
  return {
    jurisdictionCode: String(determination.jurisdiction_code),
    senderIdentity: String((policy as JsonRecord).sender_identity),
    postalAddress: String((policy as JsonRecord).postal_address),
    optOutText: String((policy as JsonRecord).opt_out_text),
  };
}

function ensureComplianceFooter(body: string, postalAddress: string, optOutText: string) {
  const parts = [body.trim()];
  if (!body.includes(postalAddress)) parts.push(postalAddress);
  if (!body.toLocaleLowerCase().includes(optOutText.toLocaleLowerCase())) parts.push(optOutText);
  return parts.join("\n\n").slice(0, 10_000);
}

async function requireBriefRow(userId: string, briefId: string, db: Db) {
  const { data, error } = await db.from("outreach_briefs").select("*").eq("user_id", userId).eq("id", briefId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new OpportunityScoutNotFoundError("Outreach brief not found.");
  return data as JsonRecord;
}

async function requireCandidateRow(userId: string, candidateId: string, db: Db) {
  const { data, error } = await db.from("outreach_candidates").select("*").eq("user_id", userId).eq("id", candidateId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new OpportunityScoutNotFoundError("Outreach candidate not found.");
  return data as JsonRecord;
}

function briefInsert(userId: string, brief: StructuredOutreachBrief) {
  return {
    user_id: userId,
    title: brief.title,
    raw_request: brief.rawRequest,
    location: brief.location,
    collaboration_types: brief.collaborationTypes,
    topics: brief.topics,
    channels: brief.channels,
    audience_fit: brief.audienceFit,
    deliverables: brief.deliverables,
    compensation_types: brief.compensationTypes,
    minimum_rate: brief.minimumRate,
    rate_currency: brief.rateCurrency,
    starts_at: brief.startsAt,
    ends_at: brief.endsAt,
    exclusions: brief.exclusions,
    preferences: brief.preferences,
    structuring_status: brief.structuringStatus,
  };
}

function mapBriefRow(row: JsonRecord): StructuredOutreachBrief & { id: string; version: number; createdAt: string; updatedAt: string } {
  return {
    id: String(row.id),
    title: String(row.title ?? "Opportunity search"),
    rawRequest: String(row.raw_request ?? ""),
    location: optionalString(row.location),
    collaborationTypes: stringArray(row.collaboration_types),
    topics: stringArray(row.topics),
    channels: stringArray(row.channels),
    audienceFit: optionalString(row.audience_fit),
    deliverables: stringArray(row.deliverables),
    compensationTypes: stringArray(row.compensation_types),
    minimumRate: typeof row.minimum_rate === "number" ? row.minimum_rate : row.minimum_rate == null ? null : Number(row.minimum_rate),
    rateCurrency: optionalString(row.rate_currency),
    startsAt: optionalString(row.starts_at),
    endsAt: optionalString(row.ends_at),
    exclusions: stringArray(row.exclusions),
    preferences: stringArray(row.preferences),
    structuringStatus: row.structuring_status === "structured" || row.structuring_status === "needs_review" ? row.structuring_status : "draft",
    version: Number(row.version ?? 1),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

function mapRunRow(row: JsonRecord, candidates: OutreachCandidate[]): OutreachRun {
  return {
    id: String(row.id),
    briefId: String(row.brief_id),
    status: row.status as OutreachRun["status"],
    deadlineAt: String(row.deadline_at),
    targetCount: Number(row.target_count ?? 10),
    searchesUsed: Number(row.searches_used ?? 0),
    fetchesUsed: Number(row.fetches_used ?? 0),
    rawProspectsSeen: Number(row.raw_prospects_seen ?? 0),
    qualifiedCount: Number(row.qualified_count ?? 0),
    outreachReadyCount: Number(row.outreach_ready_count ?? 0),
    shortfallReason: optionalString(row.shortfall_reason),
    candidates,
  };
}

function mapCandidateRow(row: JsonRecord, evidence: OutreachEvidence[], claims: OutreachClaim[]): OutreachCandidate {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    sourceKind: row.source_kind as OutreachCandidate["sourceKind"],
    provider: optionalString(row.provider),
    externalId: optionalString(row.external_id),
    displayName: String(row.display_name),
    organizationName: optionalString(row.organization_name),
    websiteUrl: optionalString(row.website_url),
    normalizedDomain: optionalString(row.normalized_domain),
    summary: String(row.summary ?? ""),
    fit: row.fit as OutreachCandidate["fit"],
    fitReason: String(row.fit_reason ?? ""),
    contactReadiness: row.contact_readiness as OutreachCandidate["contactReadiness"],
    publicBusinessEmail: optionalString(row.public_business_email),
    gaps: stringArray(row.gaps),
    unknowns: stringArray(row.unknowns),
    status: row.status as OutreachCandidate["status"],
    rejectionReason: optionalString(row.rejection_reason),
    contactId: optionalString(row.contact_id),
    opportunityId: optionalString(row.opportunity_id),
    evidence,
    claims,
  };
}

function groupByCandidate(rows: JsonRecord[], candidateIds: Set<string>) {
  const grouped = new Map<string, OutreachEvidence[]>();
  for (const row of rows) {
    const candidateId = String(row.candidate_id);
    if (!candidateIds.has(candidateId)) continue;
    const item: OutreachEvidence = {
      id: String(row.id),
      evidenceKind: row.evidence_kind as OutreachEvidence["evidenceKind"],
      url: String(row.url),
      title: String(row.title),
      publisher: optionalString(row.publisher),
      excerpt: String(row.excerpt ?? ""),
      publishedAt: optionalString(row.published_at),
      retrievedAt: String(row.retrieved_at),
    };
    grouped.set(candidateId, [...(grouped.get(candidateId) ?? []), item]);
  }
  return grouped;
}

function groupClaims(rows: JsonRecord[], links: JsonRecord[], candidateIds: Set<string>) {
  const evidenceByClaim = new Map<string, string[]>();
  for (const link of links) evidenceByClaim.set(String(link.claim_id), [...(evidenceByClaim.get(String(link.claim_id)) ?? []), String(link.evidence_id)]);
  const grouped = new Map<string, OutreachClaim[]>();
  for (const row of rows) {
    const candidateId = String(row.candidate_id);
    if (!candidateIds.has(candidateId)) continue;
    const claim: OutreachClaim = {
      id: String(row.id),
      claimType: String(row.claim_type),
      value: row.value_json,
      verificationStatus: row.verification_status as OutreachClaim["verificationStatus"],
      observedAt: optionalString(row.observed_at),
      evidenceIds: evidenceByClaim.get(String(row.id)) ?? [],
    };
    grouped.set(candidateId, [...(grouped.get(candidateId) ?? []), claim]);
  }
  return grouped;
}

function fitRank(fit: OutreachCandidate["fit"]) {
  return fit === "strong" ? 0 : fit === "possible" ? 1 : 2;
}

function readinessRank(candidate: OutreachCandidate) {
  return candidate.contactReadiness === "outreach_ready" ? 0 : candidate.contactReadiness === "discovery" ? 1 : 2;
}

function optionalString(value: unknown) {
  return typeof value === "string" && value ? value : null;
}

function stringArray(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function cleanIdempotencyKey(value: string) {
  const key = value.trim();
  return key && key.length <= 160 ? key : randomUUID();
}

export function workKey(kind: string, value: string) {
  return `${kind}:${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
}
