import { NextRequest, NextResponse } from "next/server";
import { batchApprovalAction, approvalError } from "@/lib/server/approval-inbox-store";
import { withRouteAuth } from "@/lib/server/route-envelope";
export const runtime = "nodejs";
export const POST = withRouteAuth(async (user, request: NextRequest) => {
  return NextResponse.json(
    await batchApprovalAction(user.id, await request.json()),
  );
}, { bearer: true, mappers: [approvalError] });
