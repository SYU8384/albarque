import type { AgentRuntime } from "@/lib/agent-runtime";
import {
  resolveAgentInvocation,
  type AgentInvocation,
} from "./agent-invocation";
import { parseEmailTriageRuleGroups } from "@/lib/email-triage-rule-request";
import type {
  EmailTriageContext,
  EmailTriageRuleProposal,
  EmailTriageRuleTarget
} from "@/lib/types";
import { getEmailTriageContext } from "./email-triage";
import { getEmailLabel } from "./email-triage-label-store";
import { createSupabaseAdmin } from "./supabase-admin";

type Db = ReturnType<typeof createSupabaseAdmin>;

export class EmailTriageRuleProposalRequestError extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
    this.name = "EmailTriageRuleProposalRequestError";
  }
}

export class EmailTriageRuleProposalRuntimeError extends Error {
  constructor(message = "Rule drafting is temporarily unavailable.") {
    super(message);
    this.name = "EmailTriageRuleProposalRuntimeError";
  }
}

export function emailTriageRuleProposalErrorStatus(error: unknown) {
  if (error instanceof EmailTriageRuleProposalRequestError) return error.status;
  if (error instanceof EmailTriageRuleProposalRuntimeError) return 503;
  return undefined;
}

export async function proposeEmailTriageRule(
  userId: string,
  input: {
    instruction: string;
    target: EmailTriageRuleTarget;
    scopeLabelId?: string;
    currentProposal?: EmailTriageRuleProposal;
    clientRequestId: string;
  },
  options: { db?: Db; runtime?: AgentRuntime } = {}
): Promise<EmailTriageRuleProposal> {
  const db = options.db ?? createSupabaseAdmin();
  const instruction = input.instruction.trim();
  const clientRequestId = input.clientRequestId.trim();
  if (!instruction || instruction.length > 2000) {
    throw new EmailTriageRuleProposalRequestError("A rule description of 2,000 characters or fewer is required.", 400);
  }
  if (!clientRequestId || clientRequestId.length > 160) {
    throw new EmailTriageRuleProposalRequestError("A valid client request ID is required.", 400);
  }

  if (input.scopeLabelId) {
    const label = await getEmailLabel(userId, input.scopeLabelId, db);
    if (label.kind !== "custom" || label.status !== "active") {
      throw new EmailTriageRuleProposalRequestError("Rule scope must be an active customized category.");
    }
  }
  if ((input.target.kind === "category" || input.target.kind === "exclude_category") && input.target.labelId !== input.scopeLabelId) {
    const label = await getEmailLabel(userId, input.target.labelId, db);
    if (label.kind !== "custom" || label.status !== "active") {
      throw new EmailTriageRuleProposalRequestError("Rule destination must be an active customized category.");
    }
  }



  const context = await getEmailTriageContext(userId, {
    categoryId: input.scopeLabelId,
    userMessage: "triage rule"
  }, db);
  const authoritativeContext: EmailTriageContext = input.scopeLabelId ? {
    ...context,
    categories: context.categories.filter((category) => category.id === input.scopeLabelId),
    rules: context.rules.filter((rule) => rule.scopeLabelId === input.scopeLabelId),
    ruleSets: (context.ruleSets ?? []).filter((set) => set.scopeLabelId === input.scopeLabelId)
  } : context;

  const invocation = await resolveAgentInvocation(userId, { runtime: options.runtime });
  const baseMessage = ruleProposalMessage(input);
  const first = await runProposalAttempt(invocation, {
    context: authoritativeContext,
    userMessage: baseMessage,
    idempotencyKey: `email-triage-rule-proposal:${clientRequestId}:initial`
  });
  if (first?.error || first?.setupRequired) throw new EmailTriageRuleProposalRuntimeError();
  const firstProposal = normalizeProposal(first?.emailTriageRuleProposal, input);
  if (firstProposal) return firstProposal;

  const repair = await runProposalAttempt(invocation, {
    context: authoritativeContext,
    userMessage: [
      "Your previous response did not include the required editable emailTriageRuleProposal object.",
      "Return only the structured proposal. Do not answer with prose in reply.",
      first?.reply ? `Previous prose response: ${first.reply.slice(0, 500)}` : "",
      baseMessage
    ].filter(Boolean).join("\n\n"),
    idempotencyKey: `email-triage-rule-proposal:${clientRequestId}:repair`
  });
  if (repair?.error || repair?.setupRequired) throw new EmailTriageRuleProposalRuntimeError();
  const repairedProposal = normalizeProposal(repair?.emailTriageRuleProposal, input);
  if (repairedProposal) return repairedProposal;
  throw new EmailTriageRuleProposalRequestError(
    "Albarque could not return editable conditions. Rephrase the matching description and try again."
  );
}

function ruleProposalMessage(input: {
  instruction: string;
  target: EmailTriageRuleTarget;
  scopeLabelId?: string;
  currentProposal?: EmailTriageRuleProposal;
}) {
  return [
    `Selected destination and effects (fixed): ${JSON.stringify(input.target)}`,
    input.target.kind === "category" ? `Add category ${input.target.labelId} to matching mail even when not already assigned. ${input.target.workflowView ? `Also set workflow to ${input.target.workflowView}.` : "Do not set a workflow; normal per-message triage continues."}` : "",
    input.target.kind === "exclude_workflow" ? `Keep matching mail out of workflow ${input.target.view}. Normal triage still runs and chooses another status. The conditions describe the mail to keep out, not the mail to put there.` : "",
    input.target.kind === "exclude_category" ? `Keep category ${input.target.labelId} off matching mail. The conditions describe the mail to keep out of that category.` : "",
    input.scopeLabelId ? `Customized-category scope (fixed): ${input.scopeLabelId}` : "Scope: all matching mail",
    input.currentProposal ? `Current editable draft: ${JSON.stringify(input.currentProposal)}` : "",
    input.currentProposal ? `Requested change: ${input.instruction}` : `Matching description: ${input.instruction}`,
    "Use sender_domain for a displayed sender domain and its subdomains. Reserve authenticated_domain for explicit authentication requests. If an existing rule already matches, return the requested draft and explain the overlap in warnings.",
    "Return one to three OR groups with one to four AND conditions in each group. Use semantic_matches for topics, intent, and natural-language exceptions; do not replace meaning with sender-only or literal keyword matching. Preserve condition phrases exactly, including non-English text."
  ].filter(Boolean).join("\n\n");
}

async function runProposalAttempt(
  invocation: AgentInvocation,
  input: {
    context: EmailTriageContext;
    userMessage: string;
    idempotencyKey: string;
  }
) {
  return invocation.run({
    mode: "propose_email_triage_rule",
    userMessage: input.userMessage,
    emailTriageContext: input.context
  }, {
    disableTools: true,
    idempotencyKey: input.idempotencyKey
  }).catch(() => {
    throw new EmailTriageRuleProposalRuntimeError();
  });
}

function normalizeProposal(
  proposal: unknown,
  input: {
    instruction: string;
    target: EmailTriageRuleTarget;
    currentProposal?: EmailTriageRuleProposal;
  }
): EmailTriageRuleProposal | undefined {
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) return undefined;
  const candidate = proposal as Record<string, unknown>;
  const clarification = typeof candidate.clarification === "string" ? candidate.clarification.trim() : "";
  const groups = Array.isArray(candidate.groups) && candidate.groups.length > 0
    ? parseEmailTriageRuleGroups(candidate.groups)
    : clarification ? [] : undefined;
  const summary = typeof candidate.summary === "string" ? candidate.summary.trim() : "";
  if (!groups || (!clarification && !summary)) return undefined;
  const warnings = Array.isArray(candidate.warnings)
    ? candidate.warnings.filter((warning): warning is string => typeof warning === "string")
    : [];
  return {
    originalIntent: input.currentProposal?.originalIntent || input.instruction,
    target: input.target,
    groups,
    summary: summary || clarification,
    ...(typeof candidate.confidence === "number" ? { confidence: candidate.confidence } : {}),
    warnings: Array.from(new Set(warnings.map((warning) => warning.trim()).filter(Boolean))).slice(0, 5),
    ...(clarification ? { clarification } : {})
  };
}
