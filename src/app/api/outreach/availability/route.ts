import { NextResponse } from "next/server";
import { getOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user) => {
  return NextResponse.json(await getOpportunityScoutAvailability());
});
