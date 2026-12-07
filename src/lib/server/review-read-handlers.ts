import { NextResponse } from "next/server";
import { approvalError, listApprovalInbox } from "./approval-inbox-store";
import { listReviewPackets, reviewApiErrorResponse } from "./review-store";
import { withRouteAuth } from "./route-envelope";

export const getReviewQueue = withRouteAuth(async (user, request) =>
  NextResponse.json(await listApprovalInbox(user.id, request.nextUrl.searchParams)),
{ bearer: true, mappers: [approvalError] });

export const getReviewPackets = withRouteAuth(async user =>
  NextResponse.json({ packets: await listReviewPackets(user.id) }),
{ mappers: [reviewApiErrorResponse] });
