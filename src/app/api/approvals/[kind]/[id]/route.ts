import { NextRequest, NextResponse } from "next/server";
import { getApprovalDetail, approvalError } from "@/lib/server/approval-inbox-store";
import { withRouteAuth } from "@/lib/server/route-envelope";
export const runtime = "nodejs";
export const GET = withRouteAuth(async (user, request: NextRequest,
  context: { params: Promise<{ kind: string; id: string }> },) => {
  const { kind, id } = await context.params;
  return NextResponse.json(await getApprovalDetail(user.id, kind, id));
}, { bearer: true, mappers: [approvalError] });
