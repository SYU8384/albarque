import { NextRequest, NextResponse } from "next/server";
import { emailLabelRefinementErrorStatus, listPendingEmailLabelRefinements, proposeEmailLabelRefinement } from "@/lib/server/email-label-refinements";
import { statusErrorMapper, withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as {
    instruction?: unknown;
    sourceMessageId?: unknown;
    clientRequestId?: unknown;
  };
  if (typeof body.instruction !== "string" || typeof body.clientRequestId !== "string") {
    return NextResponse.json({ error: "Instruction and clientRequestId are required." }, { status: 400 });
  }
  if (body.sourceMessageId !== undefined && typeof body.sourceMessageId !== "string") {
    return NextResponse.json({ error: "sourceMessageId must be a string." }, { status: 400 });
  }
  const proposal = await proposeEmailLabelRefinement(user.id, id, {
    instruction: body.instruction,
    clientRequestId: body.clientRequestId,
    ...(body.sourceMessageId ? { sourceMessageId: body.sourceMessageId } : {})
  });
  return NextResponse.json({ proposal }, { status: 201 });
}, { bearer: true, mappers: [statusErrorMapper(emailLabelRefinementErrorStatus, { fallbackStatus: 500 })] });

export const GET = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const status = request.nextUrl.searchParams.get("status");
  if (status && status !== "pending") {
    return NextResponse.json({ error: "Only pending category corrections can be listed." }, { status: 400 });
  }
  return NextResponse.json({ proposals: await listPendingEmailLabelRefinements(user.id, id) });
}, { bearer: true, mappers: [statusErrorMapper(emailLabelRefinementErrorStatus, { fallbackStatus: 500 })] });


