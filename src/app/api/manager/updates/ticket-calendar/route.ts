import { NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { reviewCommitmentCalendar } from "@/lib/server/commitment-calendar-review";

export const runtime = "nodejs";

async function respond(userId: string, request: NextRequest, approval?: Parameters<typeof reviewCommitmentCalendar>[3]) {
  const { searchParams } = request.nextUrl;
  const outcome = await reviewCommitmentCalendar(userId, { id: searchParams.get("id") ?? "", kind: searchParams.get("kind") }, undefined, approval);
  return NextResponse.json(outcome.body, { status: outcome.status });
}

export const GET = withRouteAuth((user, request) => respond(user.id, request));
export const POST = withRouteAuth(async (user, request) => {
  const body = await request.json().catch(() => null);
  return respond(user.id, request, {
    endsAt: body?.endsAt, revision: body?.revision, tentative: body?.tentative, locale: body?.locale,
    reviewedEvent: body?.reviewedEvent, notes: body?.notes,
  });
});
