import { NextRequest, NextResponse } from "next/server";
import type { EmailTriageFeedbackSnapshot } from "@/lib/types";
import { emailTriageFeedbackErrorStatus, listEmailTriageFeedback, submitEmailTriageFeedback } from "@/lib/server/email-triage-feedback";
import { statusErrorMapper, withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
const queues = new Set(["needs_reply", "to_do", "review", "waiting", "fyi"]);
const priorities = new Set(["high", "medium", "low"]);
const dispositions = new Set(["inbox", "archived", "spam", "trash", "system_hidden"]);
const flags = new Set(["risk", "deadline", "security", "vip"]);

export const GET = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => { const { id } = await context.params;
  return NextResponse.json({ feedback: await listEmailTriageFeedback(user.id, id) });
}, { bearer: true, mappers: [statusErrorMapper(emailTriageFeedbackErrorStatus, { fallbackStatus: 500 })] });

export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => { const { id } = await context.params;
  const body = await request.json().catch(() => ({})) as { reason?: unknown; before?: unknown; after?: unknown; clientRequestId?: unknown };
  if (typeof body.reason !== "string" || typeof body.clientRequestId !== "string" || !isSnapshot(body.before) || !isSnapshot(body.after)) {
    return NextResponse.json({ error: "reason, before, after, and clientRequestId are required." }, { status: 400 });
  }
  return NextResponse.json({ feedback: await submitEmailTriageFeedback(user.id, id, {
    reason: body.reason, before: body.before, after: body.after, clientRequestId: body.clientRequestId
  }) }, { status: 201 });
}, { bearer: true, mappers: [statusErrorMapper(emailTriageFeedbackErrorStatus, { fallbackStatus: 500 })] });

function isSnapshot(value: unknown): value is EmailTriageFeedbackSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return typeof item.queue === "string" && queues.has(item.queue) && typeof item.priority === "string" && priorities.has(item.priority) &&
    typeof item.disposition === "string" && dispositions.has(item.disposition) && Array.isArray(item.flags) && item.flags.every((flag) => typeof flag === "string" && flags.has(flag)) &&
    (item.dueAt === undefined || typeof item.dueAt === "string");
}

