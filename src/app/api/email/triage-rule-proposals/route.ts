import { NextResponse } from "next/server";
import { parseEmailTriageRuleGroups, parseEmailTriageRuleTarget, parseScopeLabelId } from "@/lib/email-triage-rule-request";
import {
  emailTriageRuleProposalErrorStatus,
  proposeEmailTriageRule
} from "@/lib/server/email-triage-rule-proposals";
import { statusErrorMapper, withRouteAuth } from "@/lib/server/route-envelope";
import type { EmailTriageRuleProposal } from "@/lib/types";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request) => {
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.instruction !== "string" || typeof body.clientRequestId !== "string") {
    return NextResponse.json({ error: "instruction and clientRequestId are required." }, { status: 400 });
  }
  const target = parseEmailTriageRuleTarget(body.target);
  if (!target) return NextResponse.json({ error: "A supported destination is required." }, { status: 400 });
  const scopeLabelId = parseScopeLabelId(body.scopeLabelId);
  if (body.scopeLabelId !== undefined && scopeLabelId === undefined) {
    return NextResponse.json({ error: "scopeLabelId must be a non-empty string." }, { status: 400 });
  }
  let currentProposal: EmailTriageRuleProposal | undefined;
  if (body.currentProposal !== undefined) {
    if (!body.currentProposal || typeof body.currentProposal !== "object" || Array.isArray(body.currentProposal)) {
      return NextResponse.json({ error: "currentProposal must be an object." }, { status: 400 });
    }
    const current = body.currentProposal as Record<string, unknown>;
    const groups = parseEmailTriageRuleGroups(current.groups);
    if (!groups) return NextResponse.json({ error: "currentProposal contains invalid conditions." }, { status: 400 });
    currentProposal = {
      originalIntent: typeof current.originalIntent === "string" ? current.originalIntent : body.instruction,
      target,
      groups,
      summary: typeof current.summary === "string" ? current.summary : "",
      warnings: Array.isArray(current.warnings) ? current.warnings.filter((warning): warning is string => typeof warning === "string") : []
    };
  }
  const proposal = await proposeEmailTriageRule(user.id, {
    instruction: body.instruction,
    target,
    clientRequestId: body.clientRequestId,
    ...(scopeLabelId ? { scopeLabelId } : {}),
    ...(currentProposal ? { currentProposal } : {})
  });
  return NextResponse.json({ proposal });
}, { bearer: true, mappers: [statusErrorMapper(emailTriageRuleProposalErrorStatus, { fallbackStatus: 500 })] });
