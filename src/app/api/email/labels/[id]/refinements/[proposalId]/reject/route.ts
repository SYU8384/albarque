import { NextRequest, NextResponse } from "next/server";
import { emailLabelRefinementErrorStatus, rejectEmailLabelRefinement } from "@/lib/server/email-label-refinements";
import { statusErrorMapper, withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const PATCH = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string; proposalId: string }> }) => {
  const { id, proposalId } = await context.params;
  return NextResponse.json({ proposal: await rejectEmailLabelRefinement(user.id, id, proposalId) });
}, { bearer: true, mappers: [statusErrorMapper(emailLabelRefinementErrorStatus, { fallbackStatus: 500 })] });
