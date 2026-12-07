import { createHash } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runAgentWorkflow } from "./agent-invocation";
import {
  domainFromUrl,
  isPublicHttpUrl,
  normalizePublicBusinessEmail,
  opportunityScoutLimits,
} from "@/lib/opportunity-scout";
import type { AgentResponsePayload } from "@/lib/types";
import { recordAgentUsageEvent } from "./agent-usage";
import { ensureOpenClawUserBinding } from "./openclaw-bindings";
import { invokeProductWebTool, isAllowedPublicFetchUrl, ProductWebToolError } from "./product-web-tools";
import { workKey } from "./opportunity-scout-store";
import { createSupabaseAdmin } from "./supabase-admin";
import { getWorkspaceForUser } from "./workspace-store";

type Db = SupabaseClient;
type Row = Record<string, unknown>;

type SearchHit = {
  title: string;
  url: string;
  snippet: string;
};

type QualificationClaim = NonNullable<NonNullable<AgentResponsePayload["outreachCandidateQualification"]>["claims"]>[number];

export async function processOpportunityScoutRun(
  userId: string,
  runId: string,
  options: { maxItems?: number; maxWallMs?: number } = {},
  db: Db = createSupabaseAdmin(),
) {
  const maxItems = Math.min(Math.max(options.maxItems ?? 8, 1), 20);
  const stopAt = Date.now() + Math.min(Math.max(options.maxWallMs ?? 45_000, 5_000), 50_000);
  const binding = await ensureOpenClawUserBinding(userId, db);
  let processed = 0;

  while (processed < maxItems && Date.now() < stopAt) {
    const run = await requireRunnableRun(userId, runId, db);
    if (!run || run.status === "cancel_requested" || new Date(String(run.deadline_at)).valueOf() <= Date.now()) break;
    const item = await claimWorkItem(userId, runId, db);
    if (!item) break;
    const controller = new AbortController();
    const remaining = Math.max(1_000, Math.min(stopAt - Date.now(), new Date(String(run.deadline_at)).valueOf() - Date.now(), 45_000));
    const timeout = setTimeout(() => controller.abort(), remaining);
    try {
      const output = await processWorkItem(userId, run, item, binding, controller.signal, db);
      await completeWorkItem(userId, String(item.id), output, db);
    } catch (error) {
      await failWorkItem(userId, String(item.id), error, db);
    } finally {
      clearTimeout(timeout);
    }
    processed += 1;
  }

  const status = await reconcileRunState(userId, runId, db);
  return { processed, status };
}

export async function processActiveOpportunityScoutRuns(limit = 5, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db.from("outreach_research_runs").select("id,user_id")
    .in("status", ["queued", "running", "cancel_requested"])
    .order("created_at", { ascending: true })
    .limit(Math.min(Math.max(limit, 1), 20));
  if (error) throw new Error(error.message);
  const results = [];
  for (const row of (data ?? []) as Row[]) {
    results.push({ runId: String(row.id), userId: String(row.user_id), ...(await processOpportunityScoutRun(String(row.user_id), String(row.id), { maxItems: 4, maxWallMs: 40_000 }, db)) });
  }
  return results;
}

async function processWorkItem(
  userId: string,
  run: Row,
  item: Row,
  binding: Awaited<ReturnType<typeof ensureOpenClawUserBinding>>,
  signal: AbortSignal,
  db: Db,
) {
  const input = jsonRecord(item.input_json);
  switch (item.kind) {
    case "search":
      return processSearch(userId, run, item, input, binding.agentId, signal, db);
    case "fetch":
      return processFetch(userId, run, item, input, binding.agentId, signal, db);
    case "qualify":
      return processQualification(userId, run, item, input, binding, signal, db);
    case "verify_contact":
      return processContactVerification(userId, item, input, db);
    default:
      throw new ProductWebToolError("Unsupported outreach work item kind.", false);
  }
}

async function processSearch(
  userId: string,
  run: Row,
  item: Row,
  input: Row,
  agentId: string,
  signal: AbortSignal,
  db: Db,
) {
  if (Number(run.searches_used ?? 0) >= Number(run.search_limit ?? opportunityScoutLimits.searches)) {
    throw new ProductWebToolError("Search budget is exhausted.", false);
  }
  const query = typeof input.query === "string" ? input.query : "";
  const raw = await invokeProductWebTool({
    agentId,
    sessionKey: `opportunity-scout:${run.id}`,
    tool: "web_search",
    args: { query, count: 10 },
    idempotencyKey: String(item.idempotency_key),
    signal,
  });
  const hits = extractSearchHits(raw).slice(0, 10);
  const focusCandidateId = typeof input.focusCandidateId === "string" ? input.focusCandidateId : null;
  const { count: currentCount, error: countError } = await db.from("outreach_candidates").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("run_id", run.id);
  if (countError) throw new Error(countError.message);
  let remaining = Math.max(0, Number(run.raw_prospect_limit ?? opportunityScoutLimits.rawProspects) - (currentCount ?? 0));
  let created = 0;

  for (const hit of hits) {
    if (!remaining && !focusCandidateId) break;
    if (focusCandidateId) {
      await attachEvidenceAndFetch(userId, String(run.id), focusCandidateId, hit, item, db);
      created += 1;
      continue;
    }
    const dedupeKey = domainFromUrl(hit.url) ?? createHash("sha256").update(hit.url).digest("hex").slice(0, 24);
    const { data: candidate, error } = await db.from("outreach_candidates").upsert({
      user_id: userId,
      run_id: run.id,
      source_kind: "web",
      external_id: hit.url,
      dedupe_key: dedupeKey,
      display_name: cleanSearchTitle(hit.title),
      organization_name: cleanSearchTitle(hit.title),
      website_url: hit.url,
      normalized_domain: domainFromUrl(hit.url),
      summary: hit.snippet,
      fit: "possible",
      fit_reason: "Qualification pending.",
      contact_readiness: "discovery",
      gaps: ["Qualification pending", "Public business contact not verified"],
      unknowns: ["Budget", "Rate", "Jurisdiction"],
      status: "staged",
    }, { onConflict: "user_id,run_id,dedupe_key", ignoreDuplicates: true }).select("id").maybeSingle();
    if (error) throw new Error(error.message);
    if (!candidate) continue;
    await attachEvidenceAndFetch(userId, String(run.id), String((candidate as Row).id), hit, item, db);
    created += 1;
    remaining -= 1;
  }

  await db.from("outreach_research_runs").update({
    searches_used: Number(run.searches_used ?? 0) + 1,
    raw_prospects_seen: Number(run.raw_prospects_seen ?? 0) + created,
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId).eq("id", run.id);
  return { query, hitCount: hits.length, createdCount: created, hits: hits.map(({ title, url, snippet }) => ({ title, url, snippet: snippet.slice(0, 500) })) };
}

async function attachEvidenceAndFetch(userId: string, runId: string, candidateId: string, hit: SearchHit, item: Row, db: Db) {
  const { error: evidenceError } = await db.from("outreach_candidate_evidence").upsert({
    user_id: userId,
    candidate_id: candidateId,
    work_item_id: item.id,
    evidence_kind: "public_web",
    url: hit.url,
    title: hit.title,
    publisher: domainFromUrl(hit.url),
    excerpt: hit.snippet,
    retrieved_at: new Date().toISOString(),
  }, { onConflict: "candidate_id,url" });
  if (evidenceError) throw new Error(evidenceError.message);
  const { count, error: countError } = await db.from("outreach_work_items").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("run_id", runId).eq("kind", "fetch");
  if (countError) throw new Error(countError.message);
  if ((count ?? 0) >= opportunityScoutLimits.fetches) return;
  const { error: workError } = await db.from("outreach_work_items").upsert({
    user_id: userId,
    run_id: runId,
    kind: "fetch",
    status: "pending",
    idempotency_key: workKey("fetch", `${candidateId}:${hit.url}`),
    input_json: { candidateId, url: hit.url, title: hit.title, snippet: hit.snippet },
    max_attempts: opportunityScoutLimits.transientRetries + 1,
  }, { onConflict: "run_id,idempotency_key", ignoreDuplicates: true });
  if (workError) throw new Error(workError.message);
}

async function processFetch(
  userId: string,
  run: Row,
  item: Row,
  input: Row,
  agentId: string,
  signal: AbortSignal,
  db: Db,
) {
  const candidateId = String(input.candidateId ?? "");
  const url = String(input.url ?? "");
  if (!candidateId || !isPublicHttpUrl(url)) throw new ProductWebToolError("Fetch work item is invalid.", false);
  const raw = await invokeProductWebTool({
    agentId,
    sessionKey: `opportunity-scout:${run.id}`,
    tool: "web_fetch",
    args: { url, maxChars: 20_000 },
    idempotencyKey: String(item.idempotency_key),
    signal,
  });
  const fetchedText = collectPublicText(raw).join("\n").replace(/\s+/g, " ").trim().slice(0, 20_000);
  if (!fetchedText) throw new ProductWebToolError("Public page returned no readable text.", false);
  const title = typeof input.title === "string" ? input.title : domainFromUrl(url) ?? "Public page";
  const { error: evidenceError } = await db.from("outreach_candidate_evidence").upsert({
    user_id: userId,
    candidate_id: candidateId,
    work_item_id: item.id,
    evidence_kind: "public_web",
    url,
    title,
    publisher: domainFromUrl(url),
    excerpt: fetchedText.slice(0, 8_000),
    retrieved_at: new Date().toISOString(),
  }, { onConflict: "candidate_id,url" });
  if (evidenceError) throw new Error(evidenceError.message);
  const qualificationKey = workKey("qualify", `${candidateId}:${createHash("sha256").update(fetchedText).digest("hex")}`);
  const { error: workError } = await db.from("outreach_work_items").upsert({
    user_id: userId,
    run_id: run.id,
    kind: "qualify",
    status: "pending",
    idempotency_key: qualificationKey,
    input_json: { candidateId, evidenceUrl: url, title, snippet: input.snippet, fetchedText },
    max_attempts: opportunityScoutLimits.transientRetries + 1,
  }, { onConflict: "run_id,idempotency_key", ignoreDuplicates: true });
  if (workError) throw new Error(workError.message);
  await db.from("outreach_research_runs").update({ fetches_used: Number(run.fetches_used ?? 0) + 1, updated_at: new Date().toISOString() }).eq("user_id", userId).eq("id", run.id);
  return { url, contentLength: fetchedText.length, contentSha256: createHash("sha256").update(fetchedText).digest("hex"), text: fetchedText };
}

async function processQualification(
  userId: string,
  run: Row,
  item: Row,
  input: Row,
  binding: Awaited<ReturnType<typeof ensureOpenClawUserBinding>>,
  signal: AbortSignal,
  db: Db,
) {
  const candidateId = String(input.candidateId ?? "");
  const [candidateResult, briefResult, evidenceResult, workspace] = await Promise.all([
    db.from("outreach_candidates").select("*").eq("user_id", userId).eq("id", candidateId).maybeSingle(),
    db.from("outreach_briefs").select("*").eq("user_id", userId).eq("id", run.brief_id).maybeSingle(),
    db.from("outreach_candidate_evidence").select("*").eq("user_id", userId).eq("candidate_id", candidateId),
    getWorkspaceForUser(userId, db),
  ]);
  const error = candidateResult.error ?? briefResult.error ?? evidenceResult.error;
  if (error) throw new Error(error.message);
  if (!candidateResult.data || !briefResult.data) throw new ProductWebToolError("Qualification context no longer exists.", false);
  const evidenceRows = (evidenceResult.data ?? []) as Row[];
  const allowedUrls = new Set(evidenceRows.map((row) => String(row.url)));
  const response = await runAgentWorkflow(userId, {
    mode: "qualify_outreach_candidate",
    userMessage: `Qualify ${String((candidateResult.data as Row).display_name)} against the outreach brief.`,
    outreachQualificationInput: {
      brief: briefResult.data as Row,
      prospect: {
        title: String(input.title ?? (candidateResult.data as Row).display_name),
        url: String(input.evidenceUrl ?? (candidateResult.data as Row).website_url),
        snippet: String(input.snippet ?? (candidateResult.data as Row).summary ?? "").slice(0, 2_000),
        fetchedText: String(input.fetchedText ?? "").slice(0, 20_000),
      },
    },
  }, {
    binding,
    workspace,
    abortSignal: signal,
    disableTools: true,
    idempotencyKey: String(item.idempotency_key),
  });
  await recordAgentUsageEvent({ userId, mode: "qualify_outreach_candidate", source: "outreach", contextIds: { runId: String(run.id), candidateId, jobId: String(item.id) }, response });
  const result = response.outreachCandidateQualification;
  if (!result) throw new ProductWebToolError("OpenClaw returned no valid candidate qualification.", true);
  const email = normalizePublicBusinessEmail(result.publicBusinessEmail);
  const claims = (result.claims ?? []).map((claim) => ({ ...claim, evidenceUrls: claim.evidenceUrls.filter((url) => allowedUrls.has(url)) }));
  const verifiedEmailClaim = email ? claims.find((claim) => claim.claimType === "business_email" && claim.verificationStatus === "verified" && String(claim.value).trim().toLowerCase() === email && claim.evidenceUrls.length) : undefined;
  const { error: updateError } = await db.from("outreach_candidates").update({
    display_name: result.displayName ?? (candidateResult.data as Row).display_name,
    organization_name: result.organizationName ?? (candidateResult.data as Row).organization_name,
    website_url: isPublicHttpUrl(result.websiteUrl) ? result.websiteUrl : (candidateResult.data as Row).website_url,
    normalized_domain: domainFromUrl(result.websiteUrl) ?? (candidateResult.data as Row).normalized_domain,
    summary: result.summary ?? "",
    fit: result.fit ?? "weak",
    fit_reason: result.fitReason ?? "Evidence was insufficient for a stronger fit.",
    contact_readiness: email && verifiedEmailClaim ? "discovery" : result.contactReadiness === "no_public_contact" ? "no_public_contact" : "discovery",
    public_business_email: email && verifiedEmailClaim ? email : null,
    gaps: result.gaps ?? [],
    unknowns: unique([...(result.unknowns ?? []), "Budget", "Rate"].filter(Boolean)),
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId).eq("id", candidateId);
  if (updateError) throw new Error(updateError.message);
  await replaceCandidateClaims(userId, candidateId, claims, evidenceRows, db);
  if (email && verifiedEmailClaim) {
    const { error: verifyError } = await db.from("outreach_work_items").upsert({
      user_id: userId,
      run_id: run.id,
      kind: "verify_contact",
      status: "pending",
      idempotency_key: workKey("verify_contact", `${candidateId}:${email}`),
      input_json: { candidateId, email },
      max_attempts: 1,
    }, { onConflict: "run_id,idempotency_key", ignoreDuplicates: true });
    if (verifyError) throw new Error(verifyError.message);
  }
  return { candidateId, fit: result.fit, publicBusinessEmail: email && verifiedEmailClaim ? email : null, claimCount: claims.length };
}

async function replaceCandidateClaims(userId: string, candidateId: string, claims: QualificationClaim[], evidenceRows: Row[], db: Db) {
  const { error: deleteError } = await db.from("outreach_candidate_claims").delete().eq("user_id", userId).eq("candidate_id", candidateId);
  if (deleteError) throw new Error(deleteError.message);
  for (const claim of claims) {
    const { data, error } = await db.from("outreach_candidate_claims").insert({
      user_id: userId,
      candidate_id: candidateId,
      claim_type: claim.claimType,
      value_json: claim.value ?? { unknown: true },
      verification_status: claim.verificationStatus,
      observed_at: new Date().toISOString(),
    }).select("id").single();
    if (error || !data) throw new Error(error?.message ?? "Could not store candidate claim.");
    const evidenceIds = evidenceRows.filter((row) => claim.evidenceUrls.includes(String(row.url))).map((row) => String(row.id));
    if (evidenceIds.length) {
      const { error: linkError } = await db.from("outreach_candidate_claim_evidence").insert(evidenceIds.map((evidenceId) => ({ user_id: userId, claim_id: (data as Row).id, evidence_id: evidenceId })));
      if (linkError) throw new Error(linkError.message);
    }
  }
}

async function processContactVerification(userId: string, item: Row, input: Row, db: Db) {
  const candidateId = String(input.candidateId ?? "");
  const email = normalizePublicBusinessEmail(input.email);
  if (!candidateId || !email) throw new ProductWebToolError("Contact verification input is invalid.", false);
  const [evidenceResult, claimResult] = await Promise.all([
    db.from("outreach_candidate_evidence").select("id,excerpt,url").eq("user_id", userId).eq("candidate_id", candidateId),
    db.from("outreach_candidate_claims").select("id,value_json,verification_status").eq("user_id", userId).eq("candidate_id", candidateId).eq("claim_type", "business_email"),
  ]);
  const error = evidenceResult.error ?? claimResult.error;
  if (error) throw new Error(error.message);
  const exactEvidenceIds = new Set(((evidenceResult.data ?? []) as Row[]).filter((row) => String(row.excerpt ?? "").toLocaleLowerCase().includes(email)).map((row) => String(row.id)));
  const claimIds = ((claimResult.data ?? []) as Row[]).filter((row) => row.verification_status === "verified" && normalizePublicBusinessEmail(jsonScalar(row.value_json)) === email).map((row) => String(row.id));
  let linked = false;
  if (claimIds.length && exactEvidenceIds.size) {
    const { data: links, error: linkError } = await db.from("outreach_candidate_claim_evidence").select("claim_id,evidence_id").in("claim_id", claimIds).in("evidence_id", [...exactEvidenceIds]);
    if (linkError) throw new Error(linkError.message);
    linked = Boolean(links?.length);
  }
  const { error: updateError } = await db.from("outreach_candidates").update({
    contact_readiness: linked ? "outreach_ready" : "no_public_contact",
    public_business_email: linked ? email : null,
    updated_at: new Date().toISOString(),
  }).eq("user_id", userId).eq("id", candidateId);
  if (updateError) throw new Error(updateError.message);
  return { candidateId, email: linked ? email : null, verified: linked, workItemId: item.id };
}

async function claimWorkItem(userId: string, runId: string, db: Db) {
  const { data, error } = await db.rpc("om_claim_outreach_work_items", { p_user_id: userId, p_run_id: runId, p_limit: 1, p_lease_seconds: 90 });
  if (error) throw new Error(error.message);
  return ((Array.isArray(data) ? data[0] : data) ?? null) as Row | null;
}

async function completeWorkItem(userId: string, itemId: string, output: unknown, db: Db) {
  const { error } = await db.rpc("om_complete_outreach_work_item", { p_user_id: userId, p_work_item_id: itemId, p_output_json: output });
  if (error) throw new Error(error.message);
}

async function failWorkItem(userId: string, itemId: string, error: unknown, db: Db) {
  const retryable = error instanceof Error && error.message.startsWith("LLM_UNCERTAIN:") ? false : error instanceof ProductWebToolError ? error.retryable : true;
  const message = error instanceof Error ? error.message : "Unknown outreach work item failure.";
  if(message.startsWith("LLM_BLOCKED:")){
    const {error:blockedError}=await db.rpc("om_defer_llm_outreach_job",{p_user:userId,p_job:itemId,p_reason:message});
    if(blockedError)throw new Error(blockedError.message);return;
  }
  const { error: rpcError } = await db.rpc("om_fail_outreach_work_item", { p_user_id: userId, p_work_item_id: itemId, p_error: message, p_retryable: retryable });
  if (rpcError) throw new Error(rpcError.message);
}

async function requireRunnableRun(userId: string, runId: string, db: Db) {
  const { data, error } = await db.from("outreach_research_runs").select("*").eq("user_id", userId).eq("id", runId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || !["queued", "running", "cancel_requested"].includes(String((data as Row).status))) return null;
  return data as Row;
}

async function reconcileRunState(userId: string, runId: string, db: Db) {
  const run = await requireRunnableRun(userId, runId, db);
  if (!run) return "finished";
  const now = new Date().toISOString();
  const [workResult, candidateResult] = await Promise.all([
    db.from("outreach_work_items").select("status").eq("user_id", userId).eq("run_id", runId),
    db.from("outreach_candidates").select("fit_reason,contact_readiness").eq("user_id", userId).eq("run_id", runId).neq("status", "rejected"),
  ]);
  const error = workResult.error ?? candidateResult.error;
  if (error) throw new Error(error.message);
  const work = (workResult.data ?? []) as Row[];
  const candidates = (candidateResult.data ?? []) as Row[];
  const qualifiedCount = candidates.filter((candidate) => candidate.fit_reason !== "Qualification pending.").length;
  const outreachReadyCount = candidates.filter((candidate) => candidate.contact_readiness === "outreach_ready").length;
  const terminal = work.every((item) => ["succeeded", "failed", "cancelled"].includes(String(item.status)));
  const deadlinePassed = new Date(String(run.deadline_at)).valueOf() <= Date.now();
  const cancelRequested = run.status === "cancel_requested";
  if (cancelRequested || deadlinePassed) {
    await db.from("outreach_work_items").update({ status: "cancelled", completed_at: now, updated_at: now }).eq("user_id", userId).eq("run_id", runId).in("status", ["pending", "running"]);
  }
  const shouldFinish = terminal || cancelRequested || deadlinePassed;
  const status = cancelRequested ? "cancelled" : shouldFinish ? (qualifiedCount >= 8 ? "completed" : "partial") : "running";
  const shortfall = shouldFinish && qualifiedCount < 8
    ? `Found ${qualifiedCount} qualified prospect${qualifiedCount === 1 ? "" : "s"}; stopped without padding because evidence, contact paths, time, or source results were insufficient.`
    : null;
  const { error: updateError } = await db.from("outreach_research_runs").update({
    status,
    qualified_count: qualifiedCount,
    outreach_ready_count: outreachReadyCount,
    shortfall_reason: shortfall,
    ...(shouldFinish ? { completed_at: now } : {}),
    ...(cancelRequested ? { cancelled_at: now } : {}),
    updated_at: now,
  }).eq("user_id", userId).eq("id", runId);
  if (updateError) throw new Error(updateError.message);
  return status;
}

function extractSearchHits(value: unknown) {
  const hits = new Map<string, SearchHit>();
  const visit = (entry: unknown) => {
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < 1_000_000) {
        try { visit(JSON.parse(trimmed)); } catch {}
      }
      for (const match of trimmed.matchAll(/\[([^\]]{2,200})\]\((https?:\/\/[^\s)]+)\)/g)) add(match[2], match[1], "");
      return;
    }
    if (Array.isArray(entry)) return entry.forEach(visit);
    if (!entry || typeof entry !== "object") return;
    const row = entry as Row;
    const url = [row.url, row.link, row.href].find((item): item is string => isPublicHttpUrl(item));
    const title = [row.title, row.name].find((item): item is string => typeof item === "string");
    const snippet = [row.snippet, row.description, row.excerpt, row.text, row.content].find((item): item is string => typeof item === "string");
    if (url) add(url, title ?? domainFromUrl(url) ?? "Public result", snippet ?? "");
    Object.values(row).forEach(visit);
  };
  const add = (url: string, title: string, snippet: string) => {
    if (!isAllowedPublicFetchUrl(url)) return;
    const normalizedUrl = url.replace(/[),.;]+$/, "");
    if (!hits.has(normalizedUrl)) hits.set(normalizedUrl, { title: cleanSearchTitle(title), url: normalizedUrl, snippet: snippet.replace(/\s+/g, " ").trim().slice(0, 2_000) });
  };
  visit(value);
  return [...hits.values()];
}

function collectPublicText(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < 1_000_000) {
      try { return collectPublicText(JSON.parse(trimmed)); } catch {}
    }
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(value)) return value.flatMap(collectPublicText);
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Row).flatMap(([key, entry]) => /(?:token|authorization|query|request)/i.test(key) ? [] : collectPublicText(entry));
}

function cleanSearchTitle(value: string) {
  return value.replace(/\s+/g, " ").trim().slice(0, 200) || "Public prospect";
}

function jsonRecord(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function jsonScalar(value: unknown) {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function unique(values: string[]) {
  return [...new Set(values)];
}
