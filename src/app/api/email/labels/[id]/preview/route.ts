import { NextResponse, type NextRequest } from "next/server";
import { previewEmailLabelRecentMatches } from "@/lib/server/email-triage-label-policy";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, _request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  return NextResponse.json({ preview: await previewEmailLabelRecentMatches(user.id, id) });
}, { mappers: [emailApiErrorResponse] });
