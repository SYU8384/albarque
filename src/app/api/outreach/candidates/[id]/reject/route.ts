import { NextRequest, NextResponse } from "next/server";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { opportunityScoutStoreError, rejectOutreachCandidate } from "@/lib/server/opportunity-scout-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  const payload = await request.json().catch(() => ({})) as { reason?: string };
  return NextResponse.json({ candidate: await rejectOutreachCandidate(user.id, (await params).id, payload.reason) });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


