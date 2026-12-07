import { NextRequest, NextResponse } from "next/server";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { opportunityScoutStoreError, shortlistOutreachCandidate } from "@/lib/server/opportunity-scout-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  return NextResponse.json({ result: await shortlistOutreachCandidate(user.id, (await params).id) });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


