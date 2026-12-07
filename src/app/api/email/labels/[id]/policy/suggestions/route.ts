import { NextResponse, type NextRequest } from "next/server";
import { suggestDirectCategoryPolicies } from "@/lib/server/email-category-interpretation-lifecycle";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { definition?: unknown };
  if (typeof body.definition !== "string" || !body.definition.trim()) {
    return NextResponse.json({ error: "Category matching instructions are required." }, { status: 400 });
  }
  const suggestions = await suggestDirectCategoryPolicies(user.id, id, { definition: body.definition });
  return NextResponse.json({ suggestions });
}, { mappers: [emailApiErrorResponse] });
