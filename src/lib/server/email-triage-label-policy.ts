import { resolveAgentInvocation } from "./agent-invocation";
import {
  compileEmailLabelPolicy,
  compiledDomainPolicyMatch,
  evaluateCompiledLabelPolicyMatch,
  evaluateLabelPolicyMatch,
} from "./email-category-matching";
export { evaluateLabelPolicyMatch };
import type {
  AgentResponsePayload,
  CompiledEmailLabelIntentV1,
  CompiledEmailLabelPolicy as CompiledEmailLabelIntentPolicy,
  AgentEmailTriageResult,
  EmailLabelApplicationMode,
  EmailLabelCreator,
  EmailLabelIntentMatch,
  EmailLabelStatus,
  EmailLabelSummary,
  EmailTriagePatch,
  EmailTriagePriority,
  EmailTriageUserLockedField,
} from "@/lib/types";
import {
  evaluateEmailLabelIntentHardGate,
  validateEmailLabelIntentProposal,
} from "./email-label-intent";
import { recordAgentUsageEvent } from "./agent-usage";
import { createSupabaseAdmin } from "./supabase-admin";
import { getEmailMatchingEntitlement } from "./email-matching-entitlements";
import { canRunAiJob, getAiCapabilities } from "./ai-capabilities";
import {
  compilePolicy as compileMailPolicyV2,
  MailPolicyCompilationError,
} from "./email-policy-engine";
import { createOpenClawMailPolicyAdapter } from "./email-policy-openclaw-adapter";
import { evaluateSmartEmailMatching } from "./smart-email-matching-orchestration";
import type {
  SupabaseLike,
  EmailLabelRow,
  EmailLabelPolicyMessage,
  EmailMessageTriageRow,
  EmailLabelPolicyInterpretationPreview,
  EmailLabelPolicyVersionRow,
  EmailLabelRecentPreview,
  EmailLabelPolicyCompileJobProcessOptions,
  EmailLabelPolicyCompileJobRow,
  EmailLabelPolicyJobProcessOptions,
  EmailLabelPolicyJobRow,
} from "./email-triage-types";
import { EmailLabelConflictError } from "./email-triage-types";
import {
  MAX_LABEL_NAME_LENGTH,
  validateEmailLabelField,
  MAX_LABEL_FIELD_LENGTH,
  ensureDefaultEmailLabels,
  enforceCustomLabelLimit,
  slugifyEmailLabel,
  getEmailLabelBySlug,
  mapEmailLabelRow,
  mapEmailLabelPolicyVersionRow,
  getEmailLabel,
  hydrateEmailLabelsForMessages,
  parseCompiledEmailLabelPolicy,
} from "./email-triage-label-store";
import {
  emailEventForTriageRuntime,
  messageRowToInboundEmailEvent,
  normalizeLockedFields,
  emailLabelIntentMessageFromRow,
} from "./email-triage-message";
import { runWithConcurrency, normalizeJobLimit } from "./job-queue";
import {
  processClaimedJob,
  processJobQueue,
  type ClassifiedJobError,
  type JobLaneAdapter,
  type JobQueueAdapter,
} from "./job-queue";
import { applyEmailTriageUpdate } from "./email-triage-mutations";

export async function createEmailLabel(
  userId: string,
  input: {
    name: string;
    description?: string;
    routingInstructions?: string;
    counterexamples?: string;
    applicationMode?: EmailLabelApplicationMode;
    defaultPriority?: EmailTriagePriority | null;
    isPinned?: boolean;
    isHidden?: boolean;
    status?: EmailLabelStatus;
    createdBy?: EmailLabelCreator;
    applyToRecent?: boolean;
  },
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<EmailLabelSummary> {
  const name = input.name.trim();
  if (!name) throw new Error("Label name is required.");
  if (name.length > MAX_LABEL_NAME_LENGTH)
    throw new Error(
      `Label name must be ${MAX_LABEL_NAME_LENGTH} characters or fewer.`,
    );
  validateEmailLabelField(
    "Description",
    input.description?.trim(),
    MAX_LABEL_FIELD_LENGTH,
  );
  validateEmailLabelField(
    "Routing instructions",
    input.routingInstructions?.trim(),
    MAX_LABEL_FIELD_LENGTH,
  );
  validateEmailLabelField(
    "Counterexamples",
    input.counterexamples?.trim(),
    MAX_LABEL_FIELD_LENGTH,
  );

  await ensureDefaultEmailLabels(userId, db);
  const status = input.status ?? "active";
  if (status === "active") await enforceCustomLabelLimit(userId, db);

  const slug = slugifyEmailLabel(name);
  const existing = await getEmailLabelBySlug(userId, slug, db);
  if (existing) {
    throw new EmailLabelConflictError(
      `A label named "${existing.name}" (${existing.status}) already uses this identifier.`,
    );
  }
  const { data, error } = await db
    .from("email_labels")
    .insert({
      user_id: userId,
      slug,
      name,
      kind: "custom",
      description: input.description?.trim() ?? "",
      routing_instructions: input.routingInstructions?.trim() ?? "",
      counterexamples: input.counterexamples?.trim() ?? "",
      application_mode: input.applicationMode ?? "auto",
      default_priority: null,
      status,
      created_by: input.createdBy ?? "user",
      is_pinned: false,
      is_hidden: false,
      updated_at: new Date().toISOString(),
    })
    .select("*")
    .single();

  if (error || !data)
    throw new Error(error?.message ?? "Could not create email label.");
  const created = mapEmailLabelRow(data as EmailLabelRow);
  if (
    input.applyToRecent &&
    created.status === "active" &&
    created.applicationMode !== "manual"
  ) {
    try {
      await enqueueEmailLabelPolicyJobs(
        userId,
        created.id,
        { windowDays: 30, limit: 100 },
        db,
      );
    } catch (applyError) {
      console.error(
        "[email-triage] failed to enqueue apply-to-recent for new label",
        applyError,
      );
    }
  }
  return created;
}

export function deterministicAutoCategoryLabelIds(
  labels: EmailLabelSummary[],
  currentAssignments: EmailLabelSummary[],
  message: EmailLabelPolicyMessage,
) {
  const currentById = new Map(
    currentAssignments.map((assignment) => [assignment.id, assignment]),
  );
  return labels.flatMap((label) => {
    if (
      label.kind !== "custom" ||
      label.status !== "active" ||
      label.isHidden ||
      label.applicationMode !== "auto" ||
      label.activePolicy ||
      (label.pendingPolicyVersionId && !label.activePolicyVersionId)
    )
      return [];
    const current = currentById.get(label.id);
    if (
      current?.assignmentState === "dismissed" ||
      current?.assignmentState === "applied"
    )
      return [];
    const policy = compileEmailLabelPolicy(label);
    if (policy.positiveDomains.length === 0) return [];
    return evaluateCompiledLabelPolicyMatch(label, policy, message).matched
      ? [label.id]
      : [];
  });
}

async function compileEmailLabelIntentWithOpenClaw(
  userId: string,
  definition: string,
  counterexamples: string,
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const invocation = await resolveAgentInvocation(userId);
  let result: AgentResponsePayload | undefined;
  try {
    result = await invocation.run(
      {
        mode: "compile_email_label_intent",
        userMessage:
          "Compile this customized Inbox category definition into a bounded matching policy.",
        emailLabelIntentInput: { definition, counterexamples },
      },
    );
    await recordAgentUsageEvent(
      {
        userId,
        mode: "compile_email_label_intent",
        source: "email_triage",
        response: result,
        success: Boolean(result.emailLabelIntentProposal) && !result.error,
        errorClass: result.emailLabelIntentProposal
          ? result.error
            ? "runtime_error"
            : undefined
          : "missing_email_label_intent",
      },
      db,
    );
  } catch (error) {
    await recordAgentUsageEvent(
      {
        userId,
        mode: "compile_email_label_intent",
        source: "email_triage",
        success: false,
        errorClass: error instanceof Error ? error.name : "runtime_error",
      },
      db,
    );
    throw error;
  }
  if (!result.emailLabelIntentProposal || result.error) {
    throw new Error(
      result.error ?? "OpenClaw returned no category interpretation.",
    );
  }
  return validateEmailLabelIntentProposal({
    definition,
    counterexamples,
    proposal: result.emailLabelIntentProposal,
  });
}

async function evaluateEmailLabelSemanticRemainder(
  userId: string,
  policy: CompiledEmailLabelIntentV1,
  message: EmailMessageTriageRow,
  db: SupabaseLike,
  contextIds: { messageId: string; jobId?: string },
): Promise<EmailLabelIntentMatch> {
  if (!policy.semanticRemainder) {
    return {
      matched: true,
      confidence: 1,
      reason: "Matched all confirmed deterministic category constraints.",
    };
  }
  if (!(await getAiCapabilities(userId, db)).available) return { matched: false, confidence: 0, reason: "AI matching is unavailable; deterministic rules remain active." };
  const invocation = await resolveAgentInvocation(userId);
  let result: AgentResponsePayload | undefined;
  try {
    result = await invocation.run(
      {
        mode: "evaluate_email_label_intent",
        userMessage:
          "Evaluate only the confirmed semantic remainder for this inbound email.",
        inboundEmailEvent: emailEventForTriageRuntime(
          messageRowToInboundEmailEvent(message, userId),
        ),
        emailLabelIntentPolicy: policy,
      },
    );
    await recordAgentUsageEvent(
      {
        userId,
        mode: "evaluate_email_label_intent",
        source: "email_triage",
        contextIds,
        response: result,
        success: Boolean(result.emailLabelIntentMatch) && !result.error,
        errorClass: result.emailLabelIntentMatch
          ? result.error
            ? "runtime_error"
            : undefined
          : "missing_email_label_intent_match",
      },
      db,
    );
  } catch (error) {
    await recordAgentUsageEvent(
      {
        userId,
        mode: "evaluate_email_label_intent",
        source: "email_triage",
        contextIds,
        success: false,
        errorClass: error instanceof Error ? error.name : "runtime_error",
      },
      db,
    );
    throw error;
  }
  if (!result.emailLabelIntentMatch || result.error) {
    throw new Error(
      result.error ?? "OpenClaw returned no semantic category decision.",
    );
  }
  return result.emailLabelIntentMatch;
}

async function getEmailLabelPolicyInterpretationForApplication(
  userId: string,
  labelId: string,
  versionId: string,
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<EmailLabelPolicyInterpretationPreview> {
  const { data, error } = await db
    .from("email_label_policy_versions")
    .select("*")
    .eq("user_id", userId)
    .eq("label_id", labelId)
    .eq("id", versionId)
    .single();
  if (error || !data)
    throw new Error(error?.message ?? "Category interpretation not found.");
  const { data: jobData, error: jobsError } = await db
    .from("email_label_policy_jobs")
    .select(
      "message_id,matched,match_confidence,match_reason,email_messages(id,sender,subject,received_at,text_body,html_body)",
    )
    .eq("user_id", userId)
    .eq("label_id", labelId)
    .eq("policy_version_id", versionId)
    .eq("job_kind", "preview")
    .eq("status", "succeeded")
    .eq("matched", true);
  if (jobsError) throw new Error(jobsError.message);
  const messages = (
    (jobData ?? []) as unknown as Array<{
      matched: boolean;
      match_confidence?: number | null;
      match_reason?: string | null;
      email_messages?: Pick<
        EmailMessageTriageRow,
        "id" | "sender" | "subject" | "received_at" | "text_body" | "html_body"
      > | null;
    }>
  ).flatMap((job) =>
    job.email_messages
      ? [
          {
            id: job.email_messages.id,
            sender: job.email_messages.sender,
            subject: job.email_messages.subject,
            receivedAt: job.email_messages.received_at,
            snippet: emailPreviewSnippet(job.email_messages),
            ...(job.match_confidence == null
              ? {}
              : { confidence: job.match_confidence }),
            reason:
              job.match_reason ??
              "Matched the confirmed category interpretation.",
          },
        ]
      : [],
  );
  return {
    version: mapEmailLabelPolicyVersionRow(data as EmailLabelPolicyVersionRow),
    boundedTo: { days: 30, messages: 100 },
    messages,
  };
}

function emailPreviewSnippet(
  message: Pick<EmailMessageTriageRow, "text_body" | "html_body">,
) {
  return (message.text_body ?? message.html_body ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function emailLabelPreviewDefinition(label: EmailLabelSummary) {
  return JSON.stringify({
    routingInstructions: label.routingInstructions,
    counterexamples: label.counterexamples,
    applicationMode: label.applicationMode,
    status: label.status,
  });
}

export async function previewEmailLabelRecentMatches(
  userId: string,
  labelId: string,
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<EmailLabelRecentPreview> {
  const label = await getEmailLabel(userId, labelId, db);
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const rows: EmailMessageTriageRow[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from("email_messages")
      .select("*")
      .eq("user_id", userId)
      .gte("received_at", since)
      .neq("triage_disposition", "system_hidden")
      .neq("triage_disposition", "trash")
      .order("received_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as EmailMessageTriageRow[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  const policy = compileEmailLabelPolicy(label);
  const matchedRows = rows.filter(
    (message) =>
      evaluateCompiledLabelPolicyMatch(label, policy, message).matched,
  );
  const appliedMessageIds = new Set<string>();
  for (let from = 0; from < matchedRows.length; from += 100) {
    const messageIds = matchedRows
      .slice(from, from + 100)
      .map((message) => message.id);
    const { data, error } = await db
      .from("email_message_labels")
      .select("message_id")
      .eq("user_id", userId)
      .eq("label_id", labelId)
      .eq("assignment_state", "applied")
      .in("message_id", messageIds);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as Array<{ message_id: string }>)
      appliedMessageIds.add(row.message_id);
  }
  const messages = matchedRows
    .filter((message) => !appliedMessageIds.has(message.id))
    .map((message) => ({
      id: message.id,
      sender: message.sender,
      subject: message.subject,
      receivedAt: message.received_at,
      snippet: emailPreviewSnippet(message),
    }));

  return {
    scanned: rows.length,
    matched: messages.length,
    definition: emailLabelPreviewDefinition(label),
    matchingBasis: policy.matchingBasis,
    boundedTo: { days: 30 },
    messages,
  };
}

export async function applyEmailLabelRecentPreview(
  userId: string,
  labelId: string,
  messageIds: string[],
  definition: string,
  db: SupabaseLike = createSupabaseAdmin(),
  policyVersionId?: string,
) {
  const label = await getEmailLabel(userId, labelId, db);
  if (policyVersionId) {
    if (label.activePolicyVersionId !== policyVersionId) {
      throw new Error(
        "This category interpretation is stale. Review the active interpretation again.",
      );
    }
    const preview = await getEmailLabelPolicyInterpretationForApplication(
      userId,
      labelId,
      policyVersionId,
      db,
    );
    if (preview.version.status !== "active")
      throw new Error("This category interpretation is not active.");
    const allowedIds = new Set(preview.messages.map((message) => message.id));
    const selectedIds = Array.from(new Set(messageIds)).filter((messageId) =>
      allowedIds.has(messageId),
    );
    if (selectedIds.length === 0)
      return { applied: 0, skipped: messageIds.length };
    return applySelectedEmailLabelPreview(
      userId,
      label,
      selectedIds,
      messageIds.length,
      db,
    );
  }
  if (emailLabelPreviewDefinition(label) !== definition) {
    throw new Error(
      "This category changed after the preview. Review matches again before applying it.",
    );
  }
  if (label.status !== "active") {
    throw new Error("This category is no longer active.");
  }

  const preview = await previewEmailLabelRecentMatches(userId, labelId, db);
  const allowedIds = new Set(preview.messages.map((message) => message.id));
  const selectedIds = Array.from(new Set(messageIds)).filter((messageId) =>
    allowedIds.has(messageId),
  );
  if (selectedIds.length === 0)
    return { applied: 0, skipped: messageIds.length };

  return applySelectedEmailLabelPreview(
    userId,
    label,
    selectedIds,
    messageIds.length,
    db,
  );
}

async function applySelectedEmailLabelPreview(
  userId: string,
  label: EmailLabelSummary,
  selectedIds: string[],
  requestedCount: number,
  db: SupabaseLike,
) {
  const now = new Date().toISOString();
  const { error } = await db.from("email_message_labels").upsert(
    selectedIds.map((messageId) => ({
      user_id: userId,
      message_id: messageId,
      label_id: label.id,
      source: "user",
      confidence: 1,
      reason: `Confirmed from ${label.name} recent-match preview.`,
      assignment_state: "applied",
      decided_at: now,
      updated_at: now,
    })),
    { onConflict: "message_id,label_id" },
  );
  if (error) throw new Error(error.message);
  return {
    applied: selectedIds.length,
    appliedMessageIds: selectedIds,
    skipped: requestedCount - selectedIds.length,
  };
}

const CATEGORY_POLICY_COMPILE_TIMEOUT_MS = 180_000;

const CATEGORY_POLICY_COMPILE_RETRY_BACKOFF_MS = 10_000;

function withCategoryPolicyCompileDeadline<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Category interpretation timed out.")),
      CATEGORY_POLICY_COMPILE_TIMEOUT_MS,
    );
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export async function processEmailLabelPolicyCompileJobs(
  limit = 5,
  db: SupabaseLike = createSupabaseAdmin(),
  options: EmailLabelPolicyCompileJobProcessOptions = {},
) {
  const adapter: JobQueueAdapter<EmailLabelPolicyCompileJobRow> = {
    name: "email-label-policy-compile",
    batchSize: { min: 1, max: 20, default: 5 },
    claim: (claimLimit) =>
      claimEmailLabelPolicyCompileJobs(claimLimit, db, options),
    process: async (job) => {
      if (!await canRunAiJob(job.user_id, (job as typeof job & {created_at?:string}).created_at, db)) throw new MailPolicyCompilationError("AI assistance is unavailable; the saved category is unchanged.", "entitlement_required");
      const clarification = await compileEmailLabelPolicyVersion(job, db);
      return clarification ? { error: clarification } : undefined;
    },
    complete: (job) => finishEmailLabelPolicyCompileJob(job.id, db),
    // Check the LLM_BLOCKED prefix before the error class: a
    // MailPolicyCompilationError carrying that prefix must still defer,
    // matching the pre-refactor message-first ordering.
    classifyError: (message, error) =>
      message.startsWith("LLM_BLOCKED:")
        ? null
        : error instanceof MailPolicyCompilationError
          ? { kind: "terminal", message }
          : null,
    fail: async (job, error) => {
      await failEmailLabelPolicyCompileJob(job, error, db);
    },
  };
  return processJobQueue(adapter, limit);
}

async function compileEmailLabelPolicyVersion(
  job: EmailLabelPolicyCompileJobRow,
  db: SupabaseLike,
) {
  const { data, error } = await db
    .from("email_label_policy_versions")
    .select("*")
    .eq("user_id", job.user_id)
    .eq("label_id", job.label_id)
    .eq("id", job.policy_version_id)
    .single();
  if (error || !data)
    throw new Error(error?.message ?? "Category interpretation not found.");
  const version = data as EmailLabelPolicyVersionRow;
  const label = await getEmailLabel(job.user_id, job.label_id, db);
  if (
    version.status !== "compiling" ||
    label.pendingPolicyVersionId !== version.id
  )
    return "";

  const entitlement = await getEmailMatchingEntitlement(job.user_id, db);
  let policy: Awaited<ReturnType<typeof compileMailPolicyV2>>;
  try {
    policy = await withCategoryPolicyCompileDeadline(
      compileMailPolicyV2(
        {
          definition: version.counterexamples
            ? version.definition +
              "\n\nExplicit exclusions: " +
              version.counterexamples
            : version.definition,
          target: { kind: "category", id: job.label_id },
          entitlement,
        },
        createOpenClawMailPolicyAdapter(job.user_id, db),
      ),
    );
  } catch (error) {
    if (!(error instanceof MailPolicyCompilationError)) throw error;
    await db
      .from("email_label_policy_versions")
      .update({
        status: "failed",
        preview_status: "failed",
        clarification: error.message,
        clarification_options: error.clarificationOptions,
        failure_code: error.code,
        updated_at: new Date().toISOString(),
      })
      .eq("user_id", job.user_id)
      .eq("id", version.id)
      .eq("status", "compiling");
    return error.message;
  }

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data: messageData, error: messageError } = await db
    .from("email_messages")
    .select("*")
    .eq("user_id", job.user_id)
    .gte("received_at", since)
    .not("triage_disposition", "in", "(system_hidden,trash)")
    .order("received_at", { ascending: false })
    .limit(100);
  if (messageError) throw new Error(messageError.message);
  const now = new Date().toISOString();
  const previewJobs = ((messageData ?? []) as EmailMessageTriageRow[]).map(
    (message) => ({
      user_id: job.user_id,
      label_id: job.label_id,
      message_id: message.id,
      job_kind: "preview",
      policy_version_id: version.id,
      status: "pending",
      reason: "policy_preview:" + version.id,
      run_after: now,
      updated_at: now,
    }),
  );
  if (previewJobs.length > 0) {
    const { error: previewError } = await db
      .from("email_label_policy_jobs")
      .insert(previewJobs);
    if (previewError) throw new Error(previewError.message);
  }
  const previewDone = previewJobs.length === 0;
  const { error: updateError } = await db
    .from("email_label_policy_versions")
    .update({
      compiled_policy: policy,
      explanation: policy.explanation,
      status: previewDone ? "ready" : "previewing",
      preview_status: previewDone ? "succeeded" : "running",
      preview_total: previewJobs.length,
      preview_completed: 0,
      preview_matched: 0,
      updated_at: now,
    })
    .eq("user_id", job.user_id)
    .eq("id", version.id)
    .eq("status", "compiling");
  if (updateError) throw new Error(updateError.message);
  return "";
}

async function claimEmailLabelPolicyCompileJobs(
  limit: number,
  db: SupabaseLike,
  options: EmailLabelPolicyCompileJobProcessOptions,
): Promise<EmailLabelPolicyCompileJobRow[]> {
  const normalizedLimit = Math.max(1, Math.min(Math.floor(limit), 20));
  if (typeof db.rpc === "function") {
    const { data, error } = await db.rpc(
      "om_claim_email_label_policy_compile_jobs",
      {
        p_limit: normalizedLimit,
        p_label_id: options.labelId ?? null,
        p_policy_version_id: options.policyVersionId ?? null,
      },
    );
    if (error) throw new Error(error.message);
    return (data ?? []) as EmailLabelPolicyCompileJobRow[];
  }
  const { data, error } = await db
    .from("email_label_policy_compile_jobs")
    .select("*")
    .eq("status", "pending")
    .lte("run_after", new Date().toISOString())
    .limit(normalizedLimit);
  if (error) throw new Error(error.message);
  return (data ?? []) as EmailLabelPolicyCompileJobRow[];
}

async function finishEmailLabelPolicyCompileJob(
  jobId: string,
  db: SupabaseLike,
) {
  const { error } = await db
    .from("email_label_policy_compile_jobs")
    .update({
      status: "succeeded",
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", jobId);
  if (error) throw new Error(error.message);
}

async function failEmailLabelPolicyCompileJob(
  job: EmailLabelPolicyCompileJobRow,
  classified: ClassifiedJobError,
  db: SupabaseLike,
) {
  const message = classified.message;
  if (classified.kind === "llm-blocked") {
    const { error } = await db
      .from("email_label_policy_compile_jobs")
      .update({
        status: "pending",
        attempts: Math.max(0, (job.attempts ?? 1) - 1),
        last_error: message,
        locked_at: null,
        run_after: new Date(Date.now() + 300000).toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", job.id)
      .eq("status", "running");
    if (error) throw new Error(error.message);
    return false;
  }
  const attempts = job.attempts ?? 1;
  const terminal = classified.kind === "terminal" || attempts >= 2;
  const { error } = await db
    .from("email_label_policy_compile_jobs")
    .update({
      status: terminal ? "failed" : "pending",
      last_error: message.slice(0, 500),
      run_after: terminal
        ? new Date().toISOString()
        : new Date(
            Date.now() + CATEGORY_POLICY_COMPILE_RETRY_BACKOFF_MS,
          ).toISOString(),
      locked_at: null,
      completed_at: terminal ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", job.id);
  if (error) throw new Error(error.message);
  if (terminal) {
    const cause = classified.cause;
    const failureCode =
      cause instanceof MailPolicyCompilationError
        ? cause.code
        : "runtime_failure";
    await db
      .from("email_label_policy_versions")
      .update({
        status: "failed",
        preview_status: "failed",
        clarification:
          failureCode === "clarification_required"
            ? message
            : "Albarque could not complete this interpretation. Retry interpretation or edit the description.",
        clarification_options:
          cause instanceof MailPolicyCompilationError
            ? cause.clarificationOptions
            : [],
        failure_code: failureCode,
        updated_at: new Date().toISOString(),
      })
      .eq("user_id", job.user_id)
      .eq("id", job.policy_version_id)
      .eq("status", "compiling");
  }
  return terminal;
}

export async function enqueueEmailLabelPolicyJobs(
  userId: string,
  labelId: string,
  options: { windowDays?: number; limit?: number } = {},
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<{ enqueued: number }> {
  const label = await getEmailLabel(userId, labelId, db);
  if (label.status !== "active" || label.applicationMode === "manual") {
    return { enqueued: 0 };
  }

  const windowDays = Math.max(1, Math.min(options.windowDays ?? 30, 90));
  const limit = Math.max(1, Math.min(options.limit ?? 100, 100));
  const windowStart = new Date(
    Date.now() - windowDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { data, error } = await db
    .from("email_messages")
    .select("id")
    .eq("user_id", userId)
    .gte("received_at", windowStart)
    .not("triage_disposition", "in", "(system_hidden,trash)")
    .order("received_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);

  const messageIds = ((data ?? []) as Array<{ id: string }>).map(
    (row) => row.id,
  );
  if (messageIds.length === 0) return { enqueued: 0 };

  const now = new Date().toISOString();
  const rows = messageIds.map((messageId) => ({
    user_id: userId,
    label_id: labelId,
    message_id: messageId,
    job_kind: "apply" as const,
    policy_version_id: label.activePolicyVersionId ?? null,
    status: "pending" as const,
    reason: `label_policy_changed:${labelId}`,
    run_after: now,
    updated_at: now,
  }));

  const { error: insertError } = await db
    .from("email_label_policy_jobs")
    .insert(rows);
  if (insertError && !/duplicate key/i.test(insertError.message)) {
    throw new Error(insertError.message);
  }

  const { count, error: countError } = await db
    .from("email_label_policy_jobs")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("label_id", labelId)
    .eq("status", "pending");
  if (countError) throw new Error(countError.message);

  return { enqueued: count ?? rows.length };
}

export async function processEmailLabelPolicyJobs(
  limit = 5,
  db: SupabaseLike = createSupabaseAdmin(),
  options: EmailLabelPolicyJobProcessOptions = {},
) {
  const jobs = await claimEmailLabelPolicyJobs(limit, db, options);
  const previewJobs = jobs.filter((job) => job.job_kind === "preview");
  const applyJobs = jobs.filter((job) => job.job_kind !== "preview");
  const previewConcurrency = Math.max(
    1,
    Math.min(options.concurrency ?? 1, 10),
  );
  // Preview matches travel to complete() via a per-drain side channel so the
  // public result shape stays { jobId, ok } — match data is persisted on the
  // job row, not returned to callers.
  const previewMatches = new Map<string, EmailLabelIntentMatch>();
  const previewLane: JobLaneAdapter<EmailLabelPolicyJobRow> = {
    name: "email-label-policy-preview",
    process: async (job) => {
      const match = await evaluateEmailLabelPolicyPreviewJob(job, db);
      previewMatches.set(job.id, match);
    },
    complete: (job) =>
      completeEmailLabelPolicyJob(job.id, db, previewMatches.get(job.id)),
    afterComplete: async (job) => {
      if (job.policy_version_id) {
        await refreshEmailLabelPolicyPreview(
          job.user_id,
          job.label_id,
          job.policy_version_id,
          db,
        );
      }
    },
    fail: async (job, error) => {
      const terminal = await failEmailLabelPolicyJob(job, error, db);
      if (terminal && job.policy_version_id) {
        await db
          .from("email_label_policy_versions")
          .update({
            status: "failed",
            preview_status: "failed",
            clarification:
              "Preview could not be completed after bounded retries.",
            updated_at: new Date().toISOString(),
          })
          .eq("user_id", job.user_id)
          .eq("id", job.policy_version_id);
      }
    },
    onJobError: (job, message) => {
      console.error("[email-triage] label policy preview job failed", {
        jobId: job.id,
        message,
      });
    },
  };
  const applyLane: JobLaneAdapter<EmailLabelPolicyJobRow> = {
    name: "email-label-policy-apply",
    process: (job) =>
      applyEmailLabelPolicyToMessage(
        job.user_id,
        job.label_id,
        job.message_id,
        db,
        job.policy_version_id ?? undefined,
        job.id,
      ),
    complete: (job) => completeEmailLabelPolicyJob(job.id, db),
    fail: async (job, error) => {
      await failEmailLabelPolicyJob(job, error, db);
    },
    onJobError: (job, message) => {
      console.error("[email-triage] label policy apply job failed", {
        jobId: job.id,
        message,
      });
    },
  };
  const handlerResults = await runWithConcurrency(
    previewJobs,
    previewConcurrency,
    (job) => processClaimedJob(previewLane, job),
  );
  const applyResults = await runWithConcurrency(applyJobs, 1, (job) =>
    processClaimedJob(applyLane, job),
  );
  const results = [...handlerResults, ...applyResults].map((result) => {
    if (result instanceof Error)
      return { jobId: "(unknown)", ok: false, error: result.message };
    return result;
  });
  return results;
}

async function applyEmailLabelPolicyToMessage(
  userId: string,
  labelId: string,
  messageId: string,
  db: SupabaseLike,
  policyVersionId?: string,
  jobId?: string,
) {
  const label = await getEmailLabel(userId, labelId, db);
  if (label.status !== "active" || label.applicationMode === "manual") {
    return;
  }

  const { data, error } = await db
    .from("email_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("id", messageId)
    .single();
  if (error || !data)
    throw new Error(error?.message ?? "Email message not found.");
  let message = data as EmailMessageTriageRow;

  const currentLabels =
    (await hydrateEmailLabelsForMessages(userId, [messageId], db)).get(
      messageId,
    ) ?? [];
  const currentAssignment = currentLabels.find((item) => item.id === labelId);

  if (currentAssignment?.assignmentState === "dismissed") {
    return;
  }

  if (policyVersionId && label.activePolicyVersionId !== policyVersionId) {
    return;
  }
  const evaluation =
    label.activePolicy && policyVersionId
      ? await evaluateConfirmedEmailLabelPolicy(
          userId,
          label.activePolicy,
          message,
          db,
          { messageId, jobId },
        )
      : evaluateLabelPolicyMatch(label, message);
  const patch: EmailTriagePatch = { reason: evaluation.reason };

  if (evaluation.matched) {
    if (label.applicationMode === "auto") {
      patch.addLabelIds = [labelId];
    } else if (label.applicationMode === "suggest") {
      patch.suggestLabelIds = [labelId];
    }
  } else if (
    currentAssignment &&
    (currentAssignment.source === "agent" ||
      currentAssignment.source === "fallback") &&
    currentAssignment.assignmentState === "applied"
  ) {
    patch.removeLabelIds = [labelId];
  } else {
    return;
  }

  await applyEmailTriageUpdate(userId, messageId, patch, "system", db);
}

export async function claimEmailLabelPolicyJobs(
  limit: number,
  db: SupabaseLike,
  options: EmailLabelPolicyJobProcessOptions,
): Promise<EmailLabelPolicyJobRow[]> {
  const normalizedLimit = normalizeJobLimit(limit);

  if (typeof db.rpc === "function") {
    const { data, error } = await db.rpc("om_claim_email_label_policy_jobs", {
      p_limit: normalizedLimit,
      p_label_id: options.labelId ?? null,
      p_message_id: options.messageId ?? null,
      p_policy_version_id: options.policyVersionId ?? null,
    });
    if (error) throw new Error(error.message);
    return (data ?? []) as EmailLabelPolicyJobRow[];
  }

  let query = db
    .from("email_label_policy_jobs")
    .select("*")
    .eq("status", "pending")
    .lte("run_after", new Date().toISOString());

  if (options.labelId) {
    query = query.eq("label_id", options.labelId);
  }
  if (options.messageId) {
    query = query.eq("message_id", options.messageId);
  }
  if (options.policyVersionId) {
    query = query.eq("policy_version_id", options.policyVersionId);
  }

  const { data, error } = await query
    .order("created_at", { ascending: true })
    .limit(normalizedLimit);
  if (error) throw new Error(error.message);

  const jobs = (data ?? []) as EmailLabelPolicyJobRow[];
  for (const job of jobs) {
    await db
      .from("email_label_policy_jobs")
      .update({
        status: "running",
        attempts: (job.attempts ?? 0) + 1,
        locked_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        last_error: null,
      })
      .eq("id", job.id)
      .eq("status", "pending");
  }

  return jobs.map((job) => ({
    ...job,
    status: "running",
    attempts: (job.attempts ?? 0) + 1,
  }));
}

async function completeEmailLabelPolicyJob(
  jobId: string,
  db: SupabaseLike,
  match?: EmailLabelIntentMatch,
) {
  await db
    .from("email_label_policy_jobs")
    .update({
      status: "succeeded",
      ...(match
        ? {
            matched: match.matched,
            match_confidence: match.confidence ?? null,
            match_reason: match.reason,
          }
        : {}),
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", jobId);
}

async function failEmailLabelPolicyJob(
  job: EmailLabelPolicyJobRow,
  classified: ClassifiedJobError,
  db: SupabaseLike,
) {
  const message = classified.message;
  if (classified.kind === "llm-blocked" && typeof db.rpc === "function") {
    const { error } = await db.rpc("om_defer_llm_job", {
      p_table: "email_label_policy_jobs",
      p_job_id: job.id,
      p_reason: message,
    });
    if (error) throw new Error(error.message);
    return false;
  }
  const attempts = job.attempts ?? 1;
  const terminal = classified.kind === "terminal" || attempts >= 3;
  await db
    .from("email_label_policy_jobs")
    .update({
      status: terminal ? "failed" : "pending",
      last_error: message,
      run_after: terminal
        ? new Date().toISOString()
        : new Date(Date.now() + 2 ** attempts * 1000).toISOString(),
      locked_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", job.id);
  return terminal;
}

async function evaluateEmailLabelPolicyPreviewJob(
  job: EmailLabelPolicyJobRow,
  db: SupabaseLike,
) {
  if (!job.policy_version_id)
    throw new Error("Preview job has no policy-version snapshot.");
  const { data: versionData, error: versionError } = await db
    .from("email_label_policy_versions")
    .select("*")
    .eq("user_id", job.user_id)
    .eq("label_id", job.label_id)
    .eq("id", job.policy_version_id)
    .single();
  if (versionError || !versionData)
    throw new Error(
      versionError?.message ?? "Preview policy version not found.",
    );
  const version = versionData as EmailLabelPolicyVersionRow;
  if (version.status !== "previewing") {
    return {
      matched: false,
      confidence: 0,
      reason: "Preview policy is no longer pending.",
    };
  }
  const policy = parseCompiledEmailLabelPolicy(version.compiled_policy);
  if (!policy) throw new Error("Preview policy is invalid.");
  const { data: messageData, error: messageError } = await db
    .from("email_messages")
    .select("*")
    .eq("user_id", job.user_id)
    .eq("id", job.message_id)
    .single();
  if (messageError || !messageData)
    throw new Error(messageError?.message ?? "Preview email not found.");
  const message = messageData as EmailMessageTriageRow;
  return evaluateConfirmedEmailLabelPolicy(job.user_id, policy, message, db, {
    messageId: job.message_id,
    jobId: job.id,
  });
}

async function evaluateConfirmedEmailLabelPolicy(
  userId: string,
  policy: CompiledEmailLabelIntentPolicy,
  message: EmailMessageTriageRow,
  db: SupabaseLike,
  contextIds: { messageId: string; jobId?: string },
): Promise<EmailLabelIntentMatch> {
  const id = policy.version === 2 && policy.target.kind === "category" ? policy.target.id : contextIds.messageId;
  const results = await evaluateConfirmedCategoryPolicies(userId, [{ id, policy }], message, db, contextIds);
  const resolved = results.get(id);
  if (!resolved) throw new Error("Missing category policy result.");
  return resolved;
}

async function evaluateConfirmedCategoryPolicies(
  userId: string,
  targets: Array<{ id: string; policy: CompiledEmailLabelIntentPolicy }>,
  message: EmailMessageTriageRow,
  db: SupabaseLike,
  contextIds: { messageId: string; jobId?: string },
) {
  const results = new Map<string, EmailLabelIntentMatch>();
  const compiled = targets.flatMap(({ id, policy }) => policy.version === 2 ? [{ id, version: 1, policy }] : []);
  if (compiled.length) {
    const entitlement = await getEmailMatchingEntitlement(userId, db);
    const result = await evaluateSmartEmailMatching({
      userId,
      message: {
        id: message.id,
        sender: message.sender,
        subject: message.subject,
        text: message.text_body,
        recipients: message.recipients,
        cc: message.cc,
        bcc: message.bcc,
        normalizedFromEmail: message.normalized_from_email,
        returnPath: message.return_path,
        dkimDomain: message.dkim_domain,
        spfResult: message.spf_result,
        dmarcResult: message.dmarc_result,
        listId: message.list_id,
      },
      policies: compiled,
      entitlement,
    }, db);
    const matches = new Map(result.matches.map(match => [match.policyId, match]));
    for (const { id } of compiled) {
      const match = matches.get(id);
      results.set(id, match ? { matched: true, confidence: match.confidence, reason: match.reason } : {
        matched: false,
        confidence: 0,
        reason: result.status === "paused" ? "Smart matching is paused." : "The email did not match the confirmed policy.",
      });
    }
  }
  for (const { id, policy } of targets) {
    if (policy.version !== 1) continue;
    const gate = evaluateEmailLabelIntentHardGate(policy, emailLabelIntentMessageFromRow(message));
    results.set(id, gate.eligible ? await evaluateEmailLabelSemanticRemainder(userId, policy, message, db, contextIds)
      : { matched: false, confidence: 0, reason: gate.reason });
  }
  return results;
}

async function refreshEmailLabelPolicyPreview(
  userId: string,
  labelId: string,
  versionId: string,
  db: SupabaseLike,
) {
  const { data, error } = await db
    .from("email_label_policy_jobs")
    .select("status,matched")
    .eq("user_id", userId)
    .eq("label_id", labelId)
    .eq("policy_version_id", versionId)
    .eq("job_kind", "preview");
  if (error) throw new Error(error.message);
  const jobs = (data ?? []) as Array<{
    status: string;
    matched?: boolean | null;
  }>;
  const completed = jobs.filter((job) => job.status === "succeeded").length;
  const matched = jobs.filter(
    (job) => job.status === "succeeded" && job.matched,
  ).length;
  const failedCount = jobs.filter((job) => job.status === "failed").length;
  const openCount = jobs.length - completed - failedCount;
  const allTerminal = openCount === 0;
  const versionFailed = allTerminal && completed === 0;
  const versionReady = allTerminal && completed > 0;
  const { error: updateError } = await db
    .from("email_label_policy_versions")
    .update({
      status: versionFailed ? "failed" : versionReady ? "ready" : "previewing",
      preview_status: versionFailed
        ? "failed"
        : versionReady
          ? "succeeded"
          : "running",
      preview_completed: completed,
      preview_matched: matched,
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .eq("label_id", labelId)
    .eq("id", versionId)
    .eq("status", "previewing");
  if (updateError) throw new Error(updateError.message);
}

export async function resolveConfirmedEmailLabelMatches(
  userId: string,
  labels: EmailLabelSummary[],
  currentAssignments: EmailLabelSummary[],
  message: EmailMessageTriageRow,
  db: SupabaseLike,
) {
  const dismissedIds = new Set(
    currentAssignments
      .filter((assignment) => assignment.assignmentState === "dismissed")
      .map((assignment) => assignment.id),
  );
  const activeLabels = labels.filter(
    (label) =>
      label.kind === "custom" &&
      label.status === "active" &&
      !label.isHidden &&
      label.applicationMode !== "manual" &&
      Boolean(label.activePolicy) &&
      !dismissedIds.has(label.id),
  );
  const results = await evaluateConfirmedCategoryPolicies(
    userId,
    activeLabels.flatMap(label => label.activePolicy ? [{ id: label.id, policy: label.activePolicy }] : []),
    message, db, { messageId: message.id },
  );
  const slugs = new Map(activeLabels.map(label => [label.id, label.slug]));
  return [...new Set([...results].flatMap(([id, result]) => result.matched && slugs.has(id) ? [slugs.get(id)!] : []))];
}

export function triageWithConfirmedEmailLabelMatches(
  triage: AgentEmailTriageResult,
  labels: EmailLabelSummary[],
  confirmedSlugs: string[],
): AgentEmailTriageResult {
  const compiledSlugs = new Set(
    labels.filter((label) => label.activePolicy).map((label) => label.slug),
  );
  return {
    ...triage,
    customLabelSlugs: Array.from(
      new Set([
        ...triage.customLabelSlugs.filter((slug) => !compiledSlugs.has(slug)),
        ...confirmedSlugs,
      ]),
    ),
  };
}

export function patchFromAgentTriage(
  triage: AgentEmailTriageResult,
  labels: EmailLabelSummary[],
  currentAssignments: EmailLabelSummary[],
  message: EmailMessageTriageRow,
  reason: string,
): EmailTriagePatch {
  const locked = normalizeLockedFields(message.triage_user_locked_fields);
  const labelsBySlug = new Map(labels.map((label) => [label.slug, label]));
  const currentById = new Map(
    currentAssignments.map((label) => [label.id, label]),
  );
  const policiesBySlug = new Map(
    labels.map((label) => [label.slug, compileEmailLabelPolicy(label)]),
  );
  const desiredCustomLabelSlugs = new Set<string>();

  for (const slug of triage.customLabelSlugs) {
    const label = labelsBySlug.get(slug);
    if (label?.pendingPolicyVersionId && !label.activePolicyVersionId) continue;
    if (label?.activePolicy) {
      desiredCustomLabelSlugs.add(slug);
      continue;
    }
    const policy = policiesBySlug.get(slug);
    if (!label || !policy) continue;
    const domainMatch = compiledDomainPolicyMatch(policy, message);
    if (domainMatch.excluded) continue;
    if (
      policy.positiveDomains.length > 0 &&
      !evaluateCompiledLabelPolicyMatch(label, policy, message).matched
    )
      continue;
    desiredCustomLabelSlugs.add(slug);
  }

  for (const label of labels) {
    if (
      label.kind !== "custom" ||
      label.status !== "active" ||
      label.isHidden ||
      label.applicationMode === "manual"
    )
      continue;
    if (
      label.activePolicy ||
      (label.pendingPolicyVersionId && !label.activePolicyVersionId)
    )
      continue;
    const policy = policiesBySlug.get(label.slug);
    if (!policy || policy.positiveDomains.length === 0) continue;
    if (evaluateCompiledLabelPolicyMatch(label, policy, message).matched) {
      desiredCustomLabelSlugs.add(label.slug);
    }
  }

  const autoLabelIds: string[] = [];
  const suggestLabelIds: string[] = [];

  // System topic labels are always applied automatically when matched.
  for (const slug of triage.topicSlugs) {
    const label = labelsBySlug.get(slug);
    if (!label || label.status !== "active" || label.isHidden) continue;
    const current = currentById.get(label.id);
    if (current?.assignmentState === "dismissed") continue;
    if (!current || current.assignmentState !== "applied") {
      autoLabelIds.push(label.id);
    }
  }

  for (const slug of desiredCustomLabelSlugs) {
    const label = labelsBySlug.get(slug);
    if (!label || label.status !== "active" || label.isHidden) continue;
    const current = currentById.get(label.id);
    if (current?.assignmentState === "dismissed") continue;

    if (label.applicationMode === "auto") {
      if (!current || current.assignmentState !== "applied") {
        autoLabelIds.push(label.id);
      }
    } else if (label.applicationMode === "suggest") {
      if (!current) {
        suggestLabelIds.push(label.id);
      }
    }
  }

  // Remove stale agent/fallback applied labels that are no longer desired.
  const desiredAutoSlugs = new Set([
    ...triage.topicSlugs,
    ...desiredCustomLabelSlugs,
  ]);
  const clearLabelIds = currentAssignments.flatMap((label) => {
    if (label.source !== "agent" && label.source !== "fallback") return [];
    if (label.assignmentState !== "applied") return [];
    const definition = labelsBySlug.get(label.slug);
    if (!definition) return [label.id];
    if (definition.applicationMode === "manual") return [label.id];
    if (definition.isHidden) return [label.id];
    if (
      definition.applicationMode === "auto" &&
      !desiredAutoSlugs.has(label.slug)
    )
      return [label.id];
    return [];
  });

  return {
    ...(locked.includes("queue") ? {} : { queue: triage.queue }),
    ...(locked.includes("priority") ? {} : { priority: triage.priority }),
    ...(locked.includes("disposition")
      ? {}
      : { disposition: triage.disposition }),
    ...(locked.includes("flags") ? {} : { flags: triage.flags }),
    ...(locked.includes("due_at") ? {} : { dueAt: triage.dueAt ?? null }),
    ...(autoLabelIds.length > 0 ? { addLabelIds: autoLabelIds } : {}),
    ...(suggestLabelIds.length > 0 ? { suggestLabelIds } : {}),
    ...(clearLabelIds.length > 0 ? { clearLabelIds } : {}),
    confidence: triage.confidence ?? null,
    reason: triage.reason || reason,
  };
}
