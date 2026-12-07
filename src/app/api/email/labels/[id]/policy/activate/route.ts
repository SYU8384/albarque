import { NextResponse, type NextRequest } from "next/server";
import { activateCategoryInterpretation } from "@/lib/server/email-category-interpretation-lifecycle";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { versionId?: unknown };
  if (typeof body.versionId !== "string") {
    return NextResponse.json({ error: "Policy version is required." }, { status: 400 });
  }
  return NextResponse.json(await activateCategoryInterpretation(user.id, id, body.versionId));
}, { mappers: [emailApiErrorResponse] });
