import type { AgentRuntime } from "@/lib/agent-runtime";
import { resolveAgentInvocation } from "./agent-invocation";
import type {
  EmailLabelRefinementProposalResult,
  EmailLabelSummary,
  EmailTriageContext,
  EmailTriageRuleSummary
} from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import { getEmailTriageContext } from "./email-triage";
import { evaluateLabelPolicyMatch, matchesLiteralEmailRule } from "./email-category-matching";
import { getEmailLabel } from "./email-triage-label-store";
import type { EmailMessageTriageRow } from "./email-triage-types";

type Db = ReturnType<typeof createSupabaseAdmin>;

type RefinementProposalRow = {
  id: string;
  label_id: string;
  client_request_id: string;
  instruction: string;
  plain_language_changes: unknown;
  definition_patch: unknown;
  rule_changes: unknown;
  source_message_id?: string | null;
  source_message_change: unknown;
  warnings: unknown;
  preview: unknown;
  base_label_updated_at: string;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  updated_at: string;
};

class EmailLabelRefinementRequestError extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
    this.name = "EmailLabelRefinementRequestError";
  }
}

class EmailLabelRefinementConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailLabelRefinementConflictError";
  }
}

class EmailLabelRefinementRuntimeError extends Error {
  constructor(message = "Category matching help is temporarily unavailable.") {
    super(message);
    this.name = "EmailLabelRefinementRuntimeError";
  }
}

export function emailLabelRefinementErrorStatus(error: unknown) {
  if (error instanceof EmailLabelRefinementRequestError) return error.status;
  if (error instanceof EmailLabelRefinementConflictError) return 409;
  if (error instanceof EmailLabelRefinementRuntimeError) return 503;
  return undefined;
}

export function validateEmailLabelRefinementProposal(input: {
  label: EmailLabelSummary;
  context: EmailTriageContext;
  sourceMessageId?: string;
  instruction: string;
  proposal: EmailLabelRefinementProposalResult;
}): EmailLabelRefinementProposalResult {
  if (!input.instruction.trim()) throw new EmailLabelRefinementRequestError("A category refinement instruction is required.");
  if (input.proposal.clarification) throw new EmailLabelRefinementRequestError(input.proposal.clarification);
  const attachedRules = new Map(input.context.rules
    .filter((rule) => rule.target.kind === "category" && rule.target.labelId === input.label.id)
    .map((rule) => [rule.id, rule]));
  for (const change of input.proposal.ruleChanges) {
    if (change.action === "disable" && !attachedRules.has(change.ruleId)) {
      throw new EmailLabelRefinementRequestError("The proposal referenced an unknown attached rule.");
    }
  }
  const sourceChange = input.proposal.sourceMessageChange;
  if ((sourceChange.action === "add" || sourceChange.action === "remove") && !input.sourceMessageId) {
    throw new EmailLabelRefinementRequestError("A source-message change was proposed, but the source message was not supplied.");
  }
  const matchedRuleId = input.context.messageDebug?.matchedRuleId;
  if (
    sourceChange.action === "remove" &&
    matchedRuleId &&
    attachedRules.has(matchedRuleId) &&
    !input.proposal.ruleChanges.some((change) => change.action === "disable" && change.ruleId === matchedRuleId)
  ) {
    throw new EmailLabelRefinementRequestError("Removing this match must disable the exact rule that caused the match.");
  }
  return {
    ...input.proposal,
    warnings: Object.keys(input.proposal.definitionPatch).length > 0
      ? Array.from(new Set([...input.proposal.warnings, "Definition changes are included in the bounded preview below."]))
      : input.proposal.warnings,
    sourceMessageChange: {
      ...sourceChange,
      ...(input.sourceMessageId ? { messageId: input.sourceMessageId } : {})
    }
  };
}

export async function proposeEmailLabelRefinement(
  userId: string,
  labelId: string,
  input: { instruction: string; sourceMessageId?: string; clientRequestId: string },
  options: { db?: Db; runtime?: AgentRuntime } = {}
): Promise<EmailLabelRefinementProposalResult> {
  const db = options.db ?? createSupabaseAdmin();
  const instruction = input.instruction.trim();
  const clientRequestId = input.clientRequestId.trim();
  if (!instruction || instruction.length > 2000) throw new EmailLabelRefinementRequestError("A category correction of 2,000 characters or fewer is required.");
  if (!clientRequestId || clientRequestId.length > 160) throw new EmailLabelRefinementRequestError("A valid client request ID is required.", 400);

  const existing = await findProposalByClientRequest(userId, labelId, clientRequestId, db);
  if (existing) return mapProposalRow(existing);

  const label = await getEmailLabel(userId, labelId, db);
  if (label.kind !== "custom") throw new EmailLabelRefinementRequestError("Only customized categories can be corrected.");
  if (label.status !== "active") throw new EmailLabelRefinementRequestError("Archived categories cannot be corrected.");
  const context = await getEmailTriageContext(userId, { categoryId: labelId, messageId: input.sourceMessageId }, db);
  const authoritativeContext: EmailTriageContext = {
    ...context,
    categories: context.categories.filter((category) => category.id === labelId),
    rules: context.rules.filter((rule) => rule.target.kind === "category" && rule.target.labelId === labelId),
    ruleSets: (context.ruleSets ?? []).filter((set) => set.target.kind === "category" && set.target.labelId === labelId)
  };
  if (input.sourceMessageId && authoritativeContext.messageDebug?.messageId !== input.sourceMessageId) {
    throw new EmailLabelRefinementRequestError("The source email could not be found.", 404);
  }

  const invocation = await resolveAgentInvocation(userId, { runtime: options.runtime });
  const response = await invocation.run({
    mode: "propose_email_label_refinement",
    userMessage: instruction,
    emailTriageContext: authoritativeContext
  }, {
    disableTools: true,
    idempotencyKey: `email-label-refinement:${labelId}:${clientRequestId}`
  }).catch(() => undefined);
  if (!response || response.error || response.setupRequired) throw new EmailLabelRefinementRuntimeError();
  if (!response.emailLabelRefinementProposal) {
    throw new EmailLabelRefinementRequestError("OpenClaw returned an invalid category correction.");
  }
  const proposal = validateEmailLabelRefinementProposal({
    label,
    context: authoritativeContext,
    sourceMessageId: input.sourceMessageId,
    instruction,
    proposal: response.emailLabelRefinementProposal
  });
  const preview = await buildRefinementPreview(userId, label, authoritativeContext.rules, proposal, db);
  const now = new Date().toISOString();
  const { data, error } = await db.from("email_label_refinement_proposals").insert({
    user_id: userId,
    label_id: labelId,
    client_request_id: clientRequestId,
    instruction,
    plain_language_changes: proposal.plainLanguageChanges,
    definition_patch: proposal.definitionPatch,
    rule_changes: proposal.ruleChanges,
    source_message_id: input.sourceMessageId ?? null,
    source_message_change: proposal.sourceMessageChange,
    warnings: proposal.warnings,
    preview,
    preview_message_ids: preview.changes.map((change) => change.messageId),
    base_label_updated_at: label.updatedAt ?? now,
    updated_at: now
  }).select("*").single();
  if (error || !data) {
    const duplicate = await findProposalByClientRequest(userId, labelId, clientRequestId, db);
    if (duplicate) return mapProposalRow(duplicate);
    throw new Error(error?.message ?? "Could not save category correction.");
  }
  return mapProposalRow(data as RefinementProposalRow);
}

export async function listPendingEmailLabelRefinements(userId: string, labelId: string, db: Db = createSupabaseAdmin()) {
  await getEmailLabel(userId, labelId, db);
  const { data, error } = await db.from("email_label_refinement_proposals")
    .select("*").eq("user_id", userId).eq("label_id", labelId).eq("status", "pending")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return ((data ?? []) as RefinementProposalRow[]).map(mapProposalRow);
}

export async function approveEmailLabelRefinement(
  userId: string,
  labelId: string,
  proposalId: string,
  db: Db = createSupabaseAdmin()
) {
  const { data, error } = await db.rpc("om_approve_email_label_refinement", {
    p_user_id: userId,
    p_label_id: labelId,
    p_proposal_id: proposalId
  });
  if (error || !data) {
    const message = error?.message ?? "Could not approve category correction.";
    if (/stale|not pending/i.test(message)) throw new EmailLabelRefinementConflictError(message);
    throw new Error(message);
  }
  return mapProposalRow(data as RefinementProposalRow);
}

export async function rejectEmailLabelRefinement(userId: string, labelId: string, proposalId: string, db: Db = createSupabaseAdmin()) {
  const { data: current, error: readError } = await db.from("email_label_refinement_proposals")
    .select("*").eq("user_id", userId).eq("label_id", labelId).eq("id", proposalId).maybeSingle();
  if (readError || !current) throw new EmailLabelRefinementRequestError(readError?.message ?? "Category correction not found.", 404);
  const row = current as RefinementProposalRow;
  if (row.status === "rejected") return mapProposalRow(row);
  if (row.status !== "pending") throw new EmailLabelRefinementConflictError("Category correction is no longer pending.");
  const now = new Date().toISOString();
  const { data, error } = await db.from("email_label_refinement_proposals")
    .update({ status: "rejected", finalized_at: now, updated_at: now })
    .eq("user_id", userId).eq("label_id", labelId).eq("id", proposalId).eq("status", "pending")
    .select("*").single();
  if (error || !data) throw new EmailLabelRefinementConflictError(error?.message ?? "Category correction is no longer pending.");
  return mapProposalRow(data as RefinementProposalRow);
}

async function findProposalByClientRequest(userId: string, labelId: string, clientRequestId: string, db: Db) {
  const { data, error } = await db.from("email_label_refinement_proposals")
    .select("*").eq("user_id", userId).eq("label_id", labelId).eq("client_request_id", clientRequestId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as RefinementProposalRow | null;
}

async function buildRefinementPreview(
  userId: string,
  label: EmailLabelSummary,
  attachedRules: EmailTriageRuleSummary[],
  proposal: EmailLabelRefinementProposalResult,
  db: Db
): Promise<NonNullable<EmailLabelRefinementProposalResult["preview"]>> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await db.from("email_messages")
    .select("id,sender,recipients,cc,bcc,subject,text_body,html_body,normalized_from_email,return_path,dkim_domain,spf_result,dmarc_result,list_id,received_at")
    .eq("user_id", userId).gte("received_at", since).order("received_at", { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  const messages = (data ?? []) as EmailMessageTriageRow[];
  const disabled = new Set(proposal.ruleChanges.filter((change) => change.action === "disable").map((change) => change.ruleId));
  const retained = attachedRules.filter((rule) => rule.enabled && !disabled.has(rule.id));
  const created = proposal.ruleChanges.filter((change) => change.action === "create");
  const previewLabel: EmailLabelSummary = {
    ...label,
    ...(proposal.definitionPatch.definition !== undefined ? {
      description: proposal.definitionPatch.definition,
      routingInstructions: proposal.definitionPatch.definition
    } : {}),
    ...(proposal.definitionPatch.counterexamples !== undefined
      ? { counterexamples: proposal.definitionPatch.counterexamples }
      : {})
  };
  const changes: NonNullable<EmailLabelRefinementProposalResult["preview"]>["changes"] = [];
  for (const message of messages) {
    const before = evaluateLabelPolicyMatch(label, message).matched || attachedRules.some((rule) => rule.enabled && matchesLiteralEmailRule(rule.matchType, rule.matchValue, message));
    const after = evaluateLabelPolicyMatch(previewLabel, message).matched
      || retained.some((rule) => matchesLiteralEmailRule(rule.matchType, rule.matchValue, message))
      || created.some((change) => change.action === "create" && matchesLiteralEmailRule(change.condition.type, change.condition.value.trim().toLowerCase(), message));
    if (before === after) continue;
    changes.push({
      messageId: message.id,
      before: before ? "matched" : "not_matched",
      after: after ? "matched" : "not_matched",
      reason: after ? "Expected to join this category." : "Expected to leave this category."
    });
    if (changes.length === 20) break;
  }
  return { scanned: messages.length, boundedTo: { days: 30, messages: 100, sample: 20 }, changes };
}

function mapProposalRow(row: RefinementProposalRow): EmailLabelRefinementProposalResult {
  return {
    id: row.id,
    labelId: row.label_id,
    clientRequestId: row.client_request_id,
    instruction: row.instruction,
    plainLanguageChanges: asStringArray(row.plain_language_changes),
    definitionPatch: asObject(row.definition_patch) as EmailLabelRefinementProposalResult["definitionPatch"],
    ruleChanges: asArray(row.rule_changes) as EmailLabelRefinementProposalResult["ruleChanges"],
    sourceMessageChange: {
      ...(asObject(row.source_message_change) as EmailLabelRefinementProposalResult["sourceMessageChange"]),
      ...(row.source_message_id ? { messageId: row.source_message_id } : {})
    },
    warnings: asStringArray(row.warnings),
    preview: asObject(row.preview) as NonNullable<EmailLabelRefinementProposalResult["preview"]>,
    baseLabelUpdatedAt: row.base_label_updated_at,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function asStringArray(value: unknown) {
  return asArray(value).filter((item): item is string => typeof item === "string");
}
