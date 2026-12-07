import { NextResponse } from "next/server";
import { listCalendarGaps } from "@/lib/server/calendar-gaps";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, request) => NextResponse.json(
  await listCalendarGaps(user.id, request.nextUrl.searchParams.get("urgent") === "true"),
  { headers: { "Cache-Control": "private, no-store" } },
));
