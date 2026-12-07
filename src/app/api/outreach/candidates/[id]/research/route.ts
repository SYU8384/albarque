import { after, NextRequest, NextResponse } from "next/server";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { opportunityScoutStoreError, researchOutreachCandidateMore } from "@/lib/server/opportunity-scout-store";
import { processOpportunityScoutRun } from "@/lib/server/opportunity-scout-worker";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  const result = await researchOutreachCandidateMore(user.id, (await params).id);
  after(() => processOpportunityScoutRun(user.id, result.runId, { maxItems: 4, maxWallMs: 35_000 }).catch((error) => console.error("[opportunity-scout] candidate research failed", error)));
  return NextResponse.json({ result }, { status: 202 });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


