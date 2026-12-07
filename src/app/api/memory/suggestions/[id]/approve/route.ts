import { NextResponse } from "next/server";
import { approveMemorySuggestion } from "@/lib/server/canonical-memory";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, _request: Request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const payload = await _request.json().catch(() => ({}));
  return NextResponse.json({ entry: await approveMemorySuggestion(user.id, id, undefined,
    Number.isInteger(payload.expectedRevision) ? payload.expectedRevision : undefined) });
}, { mappers: [(error) => error instanceof Error && error.message.includes("MEMORY_STALE_REVIEW") ? 409 : error instanceof Error && error.message.includes("MEMORY_CONFLICT_REQUIRES_ANSWER") ? 400 : undefined] });
