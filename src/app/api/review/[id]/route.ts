import { NextRequest, NextResponse } from "next/server";
import { getReviewPacket, reviewApiErrorResponse, updateReviewPacket } from "@/lib/server/review-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, _request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  return NextResponse.json({ packet: await getReviewPacket(user.id, id) });
}, { mappers: [reviewApiErrorResponse] });

export const PATCH = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  return NextResponse.json(await updateReviewPacket(user.id, id, await request.json()));
}, { mappers: [reviewApiErrorResponse] });
