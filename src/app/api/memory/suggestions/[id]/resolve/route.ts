import { NextRequest, NextResponse } from "next/server";
import { resolveMemoryReview, memoryReviewErrorStatus } from "@/lib/server/memory-review-resolution";
import { withRouteAuth } from "@/lib/server/route-envelope";
export const runtime = "nodejs";
export const maxDuration = 60;
export const POST = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const payload = await request.json();
  if (!Number.isInteger(payload.expectedRevision) || typeof payload.token !== "string" || typeof payload.title !== "string" || typeof payload.bodyMd !== "string") return NextResponse.json({ error: "Invalid memory review input." }, { status: 400 });
  return NextResponse.json(await resolveMemoryReview(user.id, id, payload.expectedRevision, payload.token, payload.title, payload.bodyMd));
}, { mappers: [memoryReviewErrorStatus] });
