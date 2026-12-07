import { NextRequest, NextResponse } from "next/server";
import { listManagerRoutines } from "@/lib/server/manager-routines";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { briefingScopeErrorResponse } from "@/lib/server/briefing-selection";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, request: NextRequest) => {
  return NextResponse.json({ routines: await listManagerRoutines(user.id, request.nextUrl.searchParams.get("includeDeleted") === "1") });
}, { bearer: true, mappers: [briefingScopeErrorResponse] });

export const POST = withRouteAuth(async () => NextResponse.json({ error: "Scheduled briefings have been retired." }, { status: 410 }), { bearer: true });
