/**
 * Category interpretation lifecycle use cases and invariants.
 *
 * This module owns every transition that can change a Category policy pointer.
 * The compiler, evaluator, and durable workers remain lower-level mechanisms in
 * email-triage/email-policy-engine; routes should not orchestrate them directly.
 */
import type {
  CompiledEmailLabelPolicy as CompiledEmailLabelIntentPolicy,
  EmailLabelPolicyVersionSummary,
  EmailLabelSummary
} from "@/lib/types";
import { emailLabelDefinitionHash, parseCompiledEmailLabelIntent } from "./email-label-intent";
import { getEmailMatchingEntitlement } from "./email-matching-entitlements";
import { requireAiAccess } from "./ai-capabilities";
import { normalizeEmailDomain } from "./email-domain";
import { compilePolicy, parseCompiledMailPolicyV2, type MailPolicyProposal } from "./email-policy-engine";
import { createSupabaseAdmin } from "./supabase-admin";
import { processEmailLabelPolicyCompileJobs, processEmailLabelPolicyJobs } from "./email-triage-label-policy";
import { getEmailLabel, updateEmailLabel } from "./email-triage-label-store";
import { EmailLabelConflictError } from "./email-triage-types";

type SupabaseLike = ReturnType<typeof createSupabaseAdmin>;

type EmailLabelPolicyVersionRow = {
  id: string;
  label_id: string;
  definition: string;
  counterexamples: string;
  definition_hash: string;
  compiler_version: number;
  compiled_policy: unknown;
  clarification?: string | null;
  clarification_options?: unknown;
  failure_code?: string | null;
  status: EmailLabelPolicyVersionSummary["status"];
  preview_status: EmailLabelPolicyVersionSummary["previewStatus"];
  preview_total: number;
  preview_completed: number;
  preview_matched: number;
  created_at?: string;
  confirmed_at?: string | null;
};

type PreviewMessageRow = {
  matched: boolean;
  match_confidence?: number | null;
  match_reason?: string | null;
  email_messages?: {
    id: string;
    sender: string;
    subject: string;
    received_at: string;
    text_body?: string | null;
    html_body?: string | null;
  } | null;
};

export type CategoryInterpretationPreview = {
  version: EmailLabelPolicyVersionSummary;
  boundedTo: { days: 30; messages: 100 };
  messages: Array<{
    id: string;
    sender: string;
    subject: string;
    receivedAt: string;
    snippet: string;
    confidence?: number;
    reason: string;
  }>;
};

export type CategoryInterpretationState =
  | "compiling"
  | "clarification"
  | "preview"
  | "ready"
  | "failure"
  | "activation";

const MAX_LABEL_FIELD_LENGTH = 2000;

export type DirectCategoryPolicy = {
  kind: "authenticated_sender" | "authenticated_domain_family" | "text_contains" | "semantic";
  value: string;
};

export type DirectCategoryPolicySuggestion = {
  kind: "authenticated_domain_family";
  value: string;
  matchCount: number;
  senderExamples: string[];
};

type DirectPolicySuggestionMessage = {
  sender: string;
  normalized_from_email?: string | null;
  return_path?: string | null;
  dkim_domain?: string | null;
  spf_result?: string | null;
  dmarc_result?: string | null;
  received_at: string;
  triage_disposition?: string | null;
  direction?: string | null;
};

const DIRECT_POLICY_SUGGESTION_LIMIT = 100;
const DIRECT_POLICY_STOP_WORDS = new Set(["all", "any", "email", "emails", "mail", "from", "about", "only", "sent", "include", "includes", "related", "that", "this", "with"]);

function directPolicySearchTerms(labelName: string, definition: string) {
  return Array.from(new Set((labelName + " " + definition).toLowerCase().match(/[a-z0-9][a-z0-9.-]{2,}/g) ?? []))
    .filter((term) => !DIRECT_POLICY_STOP_WORDS.has(term))
    .slice(0, 6);
}

function normalizedEmailAddress(value?: string | null) {
  if (!value) return undefined;
  const address = /<([^>]+)>/.exec(value)?.[1] ?? value;
  const normalized = address.trim().replace(/^mailto:/i, "").toLowerCase();
  return normalized.includes("@") ? normalized : undefined;
}

function domainFromEmailAddress(value?: string | null) {
  return normalizedEmailAddress(value)?.split("@")[1];
}

function isAuthenticatedSuggestionMessage(message: DirectPolicySuggestionMessage) {
  return Boolean(normalizeEmailDomain(message.dkim_domain) || message.spf_result === "pass" || message.dmarc_result === "pass");
}

function querySuggestionText(terms: string[]) {
  return terms.flatMap((term) => {
    const pattern = "%" + term.replace(/[%,()]/g, " ").trim() + "%";
    return [
      "sender.ilike." + pattern,
      "normalized_from_email.ilike." + pattern,
      "subject.ilike." + pattern,
      "text_body.ilike." + pattern,
      "html_body.ilike." + pattern
    ];
  }).join(",");
}

function directCategoryPolicyProposal(directPolicy: DirectCategoryPolicy): MailPolicyProposal {
  const value = directPolicy.value.trim();
  if (!value) throw new EmailLabelConflictError("A direct matching value is required.");
  if (directPolicy.kind === "semantic") {
    if (value.length > 1000) throw new EmailLabelConflictError("Meaning matching supports up to 1,000 characters.");
    return { clauses: [{ conditions: [], semanticCondition: value }], explanation: [] };
  }
  if (value.length > 300) throw new EmailLabelConflictError("A direct matching value must be 300 characters or fewer.");
  const explanation = directPolicy.kind === "authenticated_sender"
    ? "Matches mail with a verified sender address of " + value + "."
    : directPolicy.kind === "authenticated_domain_family"
      ? "Matches mail from the verified sender domain " + value + "."
      : "Matches mail whose subject or text includes " + value + ".";
  return {
    clauses: [{ conditions: [{ type: directPolicy.kind, value }], semanticCondition: null }],
    explanation: [explanation]
  };
}

function parseCompiledPolicy(value: unknown): CompiledEmailLabelIntentPolicy | undefined {
  return parseCompiledEmailLabelIntent(value)
    ?? parseCompiledMailPolicyV2(value) as CompiledEmailLabelIntentPolicy | undefined;
}

function mapPolicyVersion(row: EmailLabelPolicyVersionRow): EmailLabelPolicyVersionSummary {
  return {
    id: row.id,
    labelId: row.label_id,
    definition: row.definition,
    counterexamples: row.counterexamples,
    definitionHash: row.definition_hash,
    compilerVersion: row.compiler_version === 2 ? 2 : 1,
    policy: parseCompiledPolicy(row.compiled_policy),
    status: row.status,
    previewStatus: row.preview_status,
    previewTotal: row.preview_total,
    previewCompleted: row.preview_completed,
    previewMatched: row.preview_matched,
    clarificationOptions: Array.isArray(row.clarification_options)
      ? row.clarification_options
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim().slice(0, 160))
          .filter(Boolean)
          .slice(0, 4)
      : undefined,
    clarification: row.clarification ?? undefined,
    failureCode: row.failure_code === "clarification_required"
      || row.failure_code === "runtime_contract_failure"
      || row.failure_code === "runtime_failure"
      || row.failure_code === "invalid_policy"
      || row.failure_code === "entitlement_required"
      ? row.failure_code
      : undefined,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at ?? undefined
  };
}

function previewSnippet(message: Pick<NonNullable<PreviewMessageRow["email_messages"]>, "text_body" | "html_body">) {
  return (message.text_body ?? message.html_body ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function lifecycleRpcError(error: { message?: string } | null | undefined, fallback: string): never {
  const message = error?.message ?? fallback;
  if (
    /stale|cannot be|archived|not found|before deleting/i.test(message) ||
    message === "Matching instructions are too long" ||
    message === "Counterexamples are too long"
  ) {
    throw new EmailLabelConflictError(message);
  }
  throw new Error(message);
}

export function normalizeCategoryInterpretationState(version: EmailLabelPolicyVersionSummary): CategoryInterpretationState {
  if (version.status === "active") return "activation";
  if (version.failureCode === "clarification_required") return "clarification";
  if (version.status === "failed" || version.previewStatus === "failed") return "failure";
  if (version.status === "ready" && version.previewStatus === "succeeded") return "ready";
  if (version.status === "previewing" || version.previewStatus === "running") return "preview";
  return "compiling";
}

export async function startOrReplaceCategoryInterpretation(
  userId: string,
  labelId: string,
  input: { definition: string; counterexamples?: string; expectedPendingVersionId?: string | null },
  db: SupabaseLike = createSupabaseAdmin()
) {
  await requireAiAccess(userId, db);
  const label = await getEmailLabel(userId, labelId, db);
  if (label.kind !== "custom") throw new Error("Only customized categories can be interpreted.");

  const definition = input.definition.trim();
  const counterexamples = input.counterexamples?.trim() ?? "";
  if (!definition) throw new Error("Category matching instructions are required.");
  if (definition.length > MAX_LABEL_FIELD_LENGTH) throw new EmailLabelConflictError(`Matching instructions must be ${MAX_LABEL_FIELD_LENGTH} characters or fewer.`);
  if (counterexamples.length > MAX_LABEL_FIELD_LENGTH) throw new EmailLabelConflictError(`Counterexamples must be ${MAX_LABEL_FIELD_LENGTH} characters or fewer.`);
  if (typeof db.rpc !== "function") throw new Error("Atomic category-policy interpretation is unavailable.");

  const { data, error } = await db.rpc("om_begin_or_replace_email_label_policy_version", {
    p_user_id: userId,
    p_label_id: labelId,
    p_definition: definition,
    p_counterexamples: counterexamples,
    p_definition_hash: emailLabelDefinitionHash(definition, counterexamples),
    // The caller observed version is the optimistic-concurrency contract.
    p_expected_pending_version_id: input.expectedPendingVersionId ?? null
  });
  if (error || !data) lifecycleRpcError(error, "Could not start category interpretation.");
  return mapPolicyVersion(data as EmailLabelPolicyVersionRow);
}


export async function suggestDirectCategoryPolicies(
  userId: string,
  labelId: string,
  input: { definition: string },
  db: SupabaseLike = createSupabaseAdmin()
): Promise<DirectCategoryPolicySuggestion[]> {
  const label = await getEmailLabel(userId, labelId, db);
  if (label.kind !== "custom") throw new Error("Only customized categories can use direct matching suggestions.");
  const terms = directPolicySearchTerms(label.name, input.definition);
  if (terms.length === 0) return [];

  const { data, error } = await db.from("email_messages")
    .select("sender,normalized_from_email,return_path,dkim_domain,spf_result,dmarc_result,received_at,triage_disposition,direction")
    .eq("user_id", userId)
    .eq("direction", "incoming")
    .neq("triage_disposition", "system_hidden")
    .neq("triage_disposition", "trash")
    .or(querySuggestionText(terms))
    .order("received_at", { ascending: false })
    .limit(DIRECT_POLICY_SUGGESTION_LIMIT);
  if (error) throw new Error(error.message);

  const candidates = new Map<string, { matchCount: number; senderExamples: Set<string>; latestReceivedAt: string }>();
  for (const message of (data ?? []) as DirectPolicySuggestionMessage[]) {
    if (message.direction !== "incoming" || message.triage_disposition === "system_hidden" || message.triage_disposition === "trash") continue;
    if (!isAuthenticatedSuggestionMessage(message)) continue;
    const sender = normalizedEmailAddress(message.normalized_from_email ?? message.sender);
    const domains = [
      normalizeEmailDomain(message.dkim_domain),
      domainFromEmailAddress(message.return_path),
      domainFromEmailAddress(sender)
    ].filter((domain): domain is string => Boolean(domain));
    for (const domain of new Set(domains)) {
      if (!terms.some((term) => domain.includes(term))) continue;
      const current = candidates.get(domain) ?? { matchCount: 0, senderExamples: new Set<string>(), latestReceivedAt: message.received_at };
      current.matchCount += 1;
      if (sender) current.senderExamples.add(sender);
      if (message.received_at > current.latestReceivedAt) current.latestReceivedAt = message.received_at;
      candidates.set(domain, current);
    }
  }

  return Array.from(candidates, ([value, candidate]) => ({
    kind: "authenticated_domain_family" as const,
    value,
    matchCount: candidate.matchCount,
    senderExamples: Array.from(candidate.senderExamples).sort().slice(0, 3),
    latestReceivedAt: candidate.latestReceivedAt
  }))
    .sort((left, right) => right.matchCount - left.matchCount
      || right.latestReceivedAt.localeCompare(left.latestReceivedAt)
      || left.value.localeCompare(right.value))
    .slice(0, 3)
    .map(({ latestReceivedAt: _latestReceivedAt, ...suggestion }) => suggestion);
}

export async function startDirectCategoryInterpretation(
  userId: string,
  labelId: string,
  input: {
    definition: string;
    counterexamples?: string;
    expectedPendingVersionId?: string | null;
    directPolicy: DirectCategoryPolicy;
  },
  db: SupabaseLike = createSupabaseAdmin()
) {
  const entitlement = await getEmailMatchingEntitlement(userId, db);
  const label = await getEmailLabel(userId, labelId, db);
  if (label.kind !== "custom") throw new Error("Only customized categories can be interpreted.");

  const definition = input.definition.trim();
  const counterexamples = input.counterexamples?.trim() ?? "";
  if (!definition) throw new Error("Category matching instructions are required.");
  if (definition.length > MAX_LABEL_FIELD_LENGTH) throw new EmailLabelConflictError("Matching instructions must be " + MAX_LABEL_FIELD_LENGTH + " characters or fewer.");
  if (counterexamples.length > MAX_LABEL_FIELD_LENGTH) throw new EmailLabelConflictError("Counterexamples must be " + MAX_LABEL_FIELD_LENGTH + " characters or fewer.");
  if (input.directPolicy.kind === "semantic" && input.directPolicy.value.trim() !== definition) {
    throw new EmailLabelConflictError("Meaning matching must use the complete category description.");
  }
  if (counterexamples) throw new EmailLabelConflictError("Edit the description to remove counterexamples before creating an exact direct matching rule.");
  if (typeof db.rpc !== "function") throw new Error("Atomic category-policy interpretation is unavailable.");

  const compiledPolicy = await compilePolicy({
    definition,
    target: { kind: "category", id: labelId },
    entitlement,
    proposal: directCategoryPolicyProposal(input.directPolicy)
  }, {
    compile: async () => {
      throw new Error("Direct category policies must not call the AI compiler.");
    }
  });

  const { data, error } = await db.rpc("om_begin_direct_email_label_policy_version", {
    p_user_id: userId,
    p_label_id: labelId,
    p_definition: definition,
    p_counterexamples: counterexamples,
    p_definition_hash: emailLabelDefinitionHash(definition, counterexamples),
    p_compiled_policy: compiledPolicy,
    p_explanation: compiledPolicy.explanation,
    p_expected_pending_version_id: input.expectedPendingVersionId ?? null
  });
  if (error || !data) lifecycleRpcError(error, "Could not start direct category matching.");
  return mapPolicyVersion(data as EmailLabelPolicyVersionRow);
}

export async function readCategoryInterpretation(
  userId: string,
  labelId: string,
  versionId: string,
  db: SupabaseLike = createSupabaseAdmin()
): Promise<CategoryInterpretationPreview & { lifecycleState: CategoryInterpretationState }> {
  const { data, error } = await db.from("email_label_policy_versions").select("*")
    .eq("user_id", userId).eq("label_id", labelId).eq("id", versionId).single();
  if (error || !data) throw new Error(error?.message ?? "Category interpretation not found.");

  const { data: jobData, error: jobsError } = await db.from("email_label_policy_jobs")
    .select("message_id,matched,match_confidence,match_reason,email_messages(id,sender,subject,received_at,text_body,html_body)")
    .eq("user_id", userId).eq("label_id", labelId).eq("policy_version_id", versionId)
    .eq("job_kind", "preview").eq("status", "succeeded").eq("matched", true);
  if (jobsError) throw new Error(jobsError.message);

  const version = mapPolicyVersion(data as EmailLabelPolicyVersionRow);
  const messages = ((jobData ?? []) as unknown as PreviewMessageRow[]).flatMap((job) => job.email_messages ? [{
    id: job.email_messages.id,
    sender: job.email_messages.sender,
    subject: job.email_messages.subject,
    receivedAt: job.email_messages.received_at,
    snippet: previewSnippet(job.email_messages),
    ...(job.match_confidence == null ? {} : { confidence: job.match_confidence }),
    reason: job.match_reason ?? "Matched the confirmed category interpretation."
  }] : []);
  return {
    version,
    lifecycleState: normalizeCategoryInterpretationState(version),
    boundedTo: { days: 30, messages: 100 },
    messages
  };
}

const PREVIEW_DRAIN_BATCH_SIZE = 20;
const PREVIEW_DRAIN_MAX_BATCHES = 10;

export async function advanceCategoryInterpretation(labelId: string, versionId: string) {
  await processEmailLabelPolicyCompileJobs(1, undefined, { labelId, policyVersionId: versionId });
  for (let batch = 0; batch < PREVIEW_DRAIN_MAX_BATCHES; batch += 1) {
    const results = await processEmailLabelPolicyJobs(PREVIEW_DRAIN_BATCH_SIZE, undefined, {
      labelId,
      policyVersionId: versionId,
      concurrency: 5
    });
    if (results.length < PREVIEW_DRAIN_BATCH_SIZE) break;
  }
}

/** Worker/cron entry point. Lifecycle callers never choose compile and preview batches independently. */
export async function advancePendingCategoryInterpretations(limit: number) {
  const [compileResults, previewResults, stalledResults] = await Promise.all([
    processEmailLabelPolicyCompileJobs(limit),
    processEmailLabelPolicyJobs(limit, undefined, { concurrency: 5 }),
    failStaleCategoryInterpretations()
  ]);
  return { compileResults, previewResults, stalledResults };
}

const STALE_COMPILING_THRESHOLD_MS = 10 * 60 * 1000;

/**
 * Watchdog: a version must never sit in `compiling` forever. When its compile
 * job is gone (or itself terminally failed) and the version has exceeded the
 * stale threshold, mark the version failed so the client can surface a retry
 * instead of an endless spinner. Versions with an open (pending/running)
 * compile job are left alone — the worker drives those.
 */
export async function failStaleCategoryInterpretations(db: SupabaseLike = createSupabaseAdmin()) {
  const cutoff = new Date(Date.now() - STALE_COMPILING_THRESHOLD_MS).toISOString();
  const { data: staleVersions, error: versionsError } = await db.from("email_label_policy_versions")
    .select("id,user_id")
    .eq("status", "compiling")
    .lt("updated_at", cutoff)
    .limit(50);
  if (versionsError) throw new Error(versionsError.message);
  if (!staleVersions || staleVersions.length === 0) return { failed: 0 };

  const versionIds = staleVersions.map((version) => version.id as string);
  const { data: openJobs, error: jobsError } = await db.from("email_label_policy_compile_jobs")
    .select("policy_version_id")
    .in("policy_version_id", versionIds)
    .in("status", ["pending", "running"]);
  if (jobsError) throw new Error(jobsError.message);
  const openVersionIds = new Set((openJobs ?? []).map((job) => job.policy_version_id as string));

  const doomed = versionIds.filter((id) => !openVersionIds.has(id));
  if (doomed.length === 0) return { failed: 0 };
  const now = new Date().toISOString();
  const { error: updateError } = await db.from("email_label_policy_versions").update({
    status: "failed",
    preview_status: "failed",
    clarification: "Albarque could not complete this interpretation. Retry interpretation or edit the description.",
    failure_code: "runtime_failure",
    updated_at: now
  }).in("id", doomed).eq("status", "compiling");
  if (updateError) throw new Error(updateError.message);
  return { failed: doomed.length };
}

export async function activateCategoryInterpretation(
  userId: string,
  labelId: string,
  versionId: string,
  db: SupabaseLike = createSupabaseAdmin()
) {
  if (typeof db.rpc !== "function") throw new Error("Atomic category-policy activation is unavailable.");
  const { data, error } = await db.rpc("om_activate_email_label_policy_version", {
    p_user_id: userId,
    p_label_id: labelId,
    p_policy_version_id: versionId
  });
  if (error || !data) lifecycleRpcError(error, "Could not activate category interpretation.");
  const [{ version }, label] = await Promise.all([
    readCategoryInterpretation(userId, labelId, versionId, db),
    getEmailLabel(userId, labelId, db)
  ]);
  return { version, label };
}

export async function cancelCategoryInterpretation(
  userId: string,
  labelId: string,
  versionId: string,
  db: SupabaseLike = createSupabaseAdmin()
) {
  if (typeof db.rpc !== "function") throw new Error("Atomic category-policy cancellation is unavailable.");
  const { error } = await db.rpc("om_cancel_email_label_policy_version", {
    p_user_id: userId,
    p_label_id: labelId,
    p_policy_version_id: versionId
  });
  if (error) lifecycleRpcError(error, "Could not cancel category interpretation.");
  return getEmailLabel(userId, labelId, db);
}

export async function discardCategoryDraft(
  userId: string,
  labelId: string,
  db: SupabaseLike = createSupabaseAdmin()
) {
  const label = await getEmailLabel(userId, labelId, db);
  if (label.kind !== "custom") throw new Error("Only customized categories can be deleted.");
  if (label.status !== "archived" && label.status !== "proposed") {
    throw new EmailLabelConflictError("Archive this category before deleting it permanently.");
  }
  if (typeof db.rpc !== "function") throw new Error("Atomic category draft deletion is unavailable.");
  const { error } = await db.rpc("om_discard_email_label_draft", { p_user_id: userId, p_label_id: labelId });
  if (error) lifecycleRpcError(error, "Could not delete category draft.");
  return label;
}

export async function archiveCategoryInterpretation(
  userId: string,
  labelId: string,
  db: SupabaseLike = createSupabaseAdmin()
): Promise<EmailLabelSummary> {
  const label = await getEmailLabel(userId, labelId, db);
  if (label.kind !== "custom") throw new Error("Only customized categories can be archived.");
  if (typeof db.rpc !== "function") throw new Error("Atomic category archive is unavailable.");
  const { data, error } = await db.rpc("om_archive_email_label_with_rules", {
    p_user_id: userId,
    p_label_id: labelId
  });
  if (error || !data) lifecycleRpcError(error, "Could not archive email category.");
  return getEmailLabel(userId, labelId, db);
}

export async function restoreCategoryInterpretation(
  userId: string,
  labelId: string,
  db: SupabaseLike = createSupabaseAdmin()
) {
  const label = await getEmailLabel(userId, labelId, db);
  if (label.kind !== "custom" || label.status !== "archived") {
    throw new EmailLabelConflictError("Only archived customized categories can be restored.");
  }
  return updateEmailLabel(userId, labelId, { status: "active" }, db);
}
