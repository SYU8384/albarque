import { NextRequest, NextResponse } from "next/server";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { suggestReplyCompletionForEmailMessage } from "@/lib/server/email-drafts";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

const MAX_CURRENT_REPLY_LENGTH = 20_000;

export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const payload = (await request.json().catch(() => ({}))) as { currentText?: unknown };
  const currentText = typeof payload.currentText === "string" ? payload.currentText : "";

  if (currentText.length > MAX_CURRENT_REPLY_LENGTH) {
    return NextResponse.json(
      { error: `Reply text exceeds the ${MAX_CURRENT_REPLY_LENGTH}-character limit.` },
      { status: 400 }
    );
  }

  return NextResponse.json(await suggestReplyCompletionForEmailMessage(user.id, id, currentText));
}, { mappers: [emailApiErrorResponse] });
