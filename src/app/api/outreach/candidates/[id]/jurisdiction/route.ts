import { NextRequest, NextResponse } from "next/server";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { opportunityScoutStoreError, recordCandidateJurisdictionReview } from "@/lib/server/opportunity-scout-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  const payload = await request.json() as { jurisdictionCode: string; status: "established" | "unknown" | "blocked"; sourceUrl?: string | null; evidenceNote?: string };
  return NextResponse.json({ determination: await recordCandidateJurisdictionReview(user.id, (await params).id, payload) }, { status: 201 });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


