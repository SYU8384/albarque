import { NextRequest, NextResponse } from "next/server";
import { approveEmailTriageFeedback, dismissEmailTriageFeedback, emailTriageFeedbackErrorStatus } from "@/lib/server/email-triage-feedback";
import { statusErrorMapper, withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const PATCH = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string; feedbackId: string }> }) => { const { feedbackId } = await context.params;
  const body = await request.json().catch(() => ({})) as { action?: unknown };
  if (body.action === "approve") return NextResponse.json(await approveEmailTriageFeedback(user.id, feedbackId));
  if (body.action === "dismiss") return NextResponse.json({ feedback: await dismissEmailTriageFeedback(user.id, feedbackId) });
  return NextResponse.json({ error: "Use approve or dismiss." }, { status: 400 });
}, { bearer: true, mappers: [statusErrorMapper(emailTriageFeedbackErrorStatus, { fallbackStatus: 500 })] });
