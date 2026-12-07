import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { NextRequest, NextResponse } from "next/server";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { generateDraftForEmailMessage } from "@/lib/server/email-drafts";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

const MAX_CURRENT_DRAFT_LENGTH = 20_000;
const MAX_REVISION_FEEDBACK_LENGTH = 4_000;

export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const payload = await request.json().catch(() => ({})) as {
    instructions?: unknown;
    replyLanguage?: unknown;
    currentDraft?: unknown;
    revisionFeedback?: unknown;
    expectedUpdatedAt?: unknown;
  };
  const instructions = typeof payload.instructions === "string" ? payload.instructions : "";
  const currentDraft = typeof payload.currentDraft === "string" ? payload.currentDraft : "";
  const revisionFeedback = typeof payload.revisionFeedback === "string" ? payload.revisionFeedback.trim() : "";

  if (currentDraft.length > MAX_CURRENT_DRAFT_LENGTH) {
    return NextResponse.json(
      { error: `Current draft exceeds the ${MAX_CURRENT_DRAFT_LENGTH}-character limit.` },
      { status: 400 }
    );
  }
  if (payload.revisionFeedback !== undefined && !revisionFeedback) {
    return NextResponse.json({ error: "Revision feedback is required." }, { status: 400 });
  }
  if (revisionFeedback.length > MAX_REVISION_FEEDBACK_LENGTH) {
    return NextResponse.json(
      { error: `Revision feedback exceeds the ${MAX_REVISION_FEEDBACK_LENGTH}-character limit.` },
      { status: 400 }
    );
  }
  const { error: allowError } = await createSupabaseAdmin().rpc("om_approval_allow_reply", {p_user_id:user.id,p_message_id:id});
  if (allowError) throw new Error(allowError.message);
  return NextResponse.json({
    draft: await generateDraftForEmailMessage(user.id, id, {
      instructions,
      replyLanguage: typeof payload.replyLanguage === "string" ? payload.replyLanguage : undefined,
      currentDraft,
      revisionFeedback: revisionFeedback || undefined,
      expectedUpdatedAt: typeof payload.expectedUpdatedAt === "string" ? payload.expectedUpdatedAt : undefined
    })
  });
}, { bearer: true, mappers: [emailApiErrorResponse] });
