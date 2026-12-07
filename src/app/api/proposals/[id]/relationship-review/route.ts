import { NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { reviewApiErrorResponse } from "@/lib/server/review-store";
import { approveRelationshipReview, getRelationshipReview, RelationshipReviewChangedError } from "@/lib/server/relationship-review-store";
export const runtime = "nodejs";
const mappers = [(e: unknown) => e instanceof RelationshipReviewChangedError ? {status: 409, body: {error: e.message}} : reviewApiErrorResponse(e)];
export const GET = withRouteAuth(async (user, _request: NextRequest, context: {params: Promise<{id: string}>}) => {
  const {id} = await context.params;
  return NextResponse.json(await getRelationshipReview(user.id, id));
}, {mappers});
export const POST = withRouteAuth(async (user, request: NextRequest, context: {params: Promise<{id: string}>}) => {
  const {id} = await context.params;
  return NextResponse.json(await approveRelationshipReview(user.id, id, await request.json()));
}, {mappers});
