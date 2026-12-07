import { NextRequest, NextResponse } from "next/server";
import type { EmailTriageFlag, EmailTriagePatch, EmailTriagePriority, EmailTriageUserLockedField } from "@/lib/types";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { updateEmailMessageTriage } from "@/lib/server/email-commands";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

const legacyLabels = new Set([
  "needs_reply",
  "opportunity",
  "scheduling",
  "admin",
  "waiting_on_them",
  "risk",
  "fyi",
  "spam",
  "trash",
  "setup"
]);
const priorities = new Set<EmailTriagePriority>(["high", "medium", "low"]);
const queues = new Set(["needs_reply", "to_do", "review", "waiting", "fyi"]);
const dispositions = new Set(["inbox", "archived", "spam", "trash", "system_hidden"]);
const flags = new Set<EmailTriageFlag>(["risk", "deadline", "security", "vip"]);
const lockedFields = new Set<EmailTriageUserLockedField>(["queue", "priority", "disposition", "flags", "due_at", "labels"]);

export const PATCH = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const payload = (await request.json()) as EmailTriagePatch;

  if (payload.triageLabel && !legacyLabels.has(payload.triageLabel)) {
    return NextResponse.json({ error: "Unsupported triage label." }, { status: 400 });
  }
  if (payload.triagePriority && !priorities.has(payload.triagePriority)) {
    return NextResponse.json({ error: "Unsupported triage priority." }, { status: 400 });
  }
  if (payload.queue && !queues.has(payload.queue)) {
    return NextResponse.json({ error: "Unsupported triage queue." }, { status: 400 });
  }
  if (payload.priority && !priorities.has(payload.priority)) {
    return NextResponse.json({ error: "Unsupported triage priority." }, { status: 400 });
  }
  if (payload.disposition && !dispositions.has(payload.disposition)) {
    return NextResponse.json({ error: "Unsupported triage disposition." }, { status: 400 });
  }
  if (payload.flags && (!Array.isArray(payload.flags) || payload.flags.some((flag) => !flags.has(flag)))) {
    return NextResponse.json({ error: "Unsupported triage flag." }, { status: 400 });
  }
  if (payload.resetLockedFields && payload.resetLockedFields.some((field) => !lockedFields.has(field))) {
    return NextResponse.json({ error: "Unsupported locked field." }, { status: 400 });
  }
  if (payload.addLabelIds && (!Array.isArray(payload.addLabelIds) || payload.addLabelIds.some((id) => typeof id !== "string"))) {
    return NextResponse.json({ error: "addLabelIds must be an array of label ids." }, { status: 400 });
  }
  if (payload.removeLabelIds && (!Array.isArray(payload.removeLabelIds) || payload.removeLabelIds.some((id) => typeof id !== "string"))) {
    return NextResponse.json({ error: "removeLabelIds must be an array of label ids." }, { status: 400 });
  }
  if (payload.suggestLabelIds && (!Array.isArray(payload.suggestLabelIds) || payload.suggestLabelIds.some((id) => typeof id !== "string"))) {
    return NextResponse.json({ error: "suggestLabelIds must be an array of label ids." }, { status: 400 });
  }
  if (payload.acceptSuggestedLabelIds && (!Array.isArray(payload.acceptSuggestedLabelIds) || payload.acceptSuggestedLabelIds.some((id) => typeof id !== "string"))) {
    return NextResponse.json({ error: "acceptSuggestedLabelIds must be an array of label ids." }, { status: 400 });
  }
  if (payload.dismissSuggestedLabelIds && (!Array.isArray(payload.dismissSuggestedLabelIds) || payload.dismissSuggestedLabelIds.some((id) => typeof id !== "string"))) {
    return NextResponse.json({ error: "dismissSuggestedLabelIds must be an array of label ids." }, { status: 400 });
  }
  if (payload.clearDismissedLabelIds && (!Array.isArray(payload.clearDismissedLabelIds) || payload.clearDismissedLabelIds.some((id) => typeof id !== "string"))) {
    return NextResponse.json({ error: "clearDismissedLabelIds must be an array of label ids." }, { status: 400 });
  }
  if (payload.dueAt && Number.isNaN(new Date(payload.dueAt).getTime())) {
    return NextResponse.json({ error: "Invalid dueAt date." }, { status: 400 });
  }
  if (payload.expectedUpdatedAt !== undefined && (typeof payload.expectedUpdatedAt !== "string" || Number.isNaN(new Date(payload.expectedUpdatedAt).getTime()))) {
    return NextResponse.json({ error: "Invalid expectedUpdatedAt." }, { status: 400 });
  }
  if (payload.confidence !== undefined && payload.confidence !== null && (payload.confidence < 0 || payload.confidence > 1)) {
    return NextResponse.json({ error: "Confidence must be between 0 and 1." }, { status: 400 });
  }

  return NextResponse.json({
    message: await updateEmailMessageTriage(user.id, id, payload)
  });
}, { mappers: [emailApiErrorResponse] });
