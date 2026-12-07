import { NextRequest, NextResponse } from "next/server";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { regenerateEmailDraft } from "@/lib/server/email-drafts";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const payload = (await request.json().catch(() => ({}))) as {
    feedback?: string;
    expectedUpdatedAt?: string;
    revisionReason?: "thread_reply" | "manual_revise" | "queue_change" | "regeneration";
  };
  const draft = await regenerateEmailDraft(user.id, id, {
    revisionFeedback: payload.feedback ?? "",
    expectedUpdatedAt: payload.expectedUpdatedAt,
    revisionReason: payload.revisionReason ?? "manual_revise"
  });
  return NextResponse.json({ draft });
}, { mappers: [emailApiErrorResponse] });