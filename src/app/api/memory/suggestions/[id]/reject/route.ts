import { NextResponse } from "next/server";
import { rejectMemorySuggestion } from "@/lib/server/canonical-memory";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, _request: Request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  return NextResponse.json({ entry: await rejectMemorySuggestion(user.id, id) });
});
