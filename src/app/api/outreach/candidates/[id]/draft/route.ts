import { NextRequest, NextResponse } from "next/server";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { createOutreachCandidateDraft, opportunityScoutStoreError } from "@/lib/server/opportunity-scout-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  return NextResponse.json({ draft: await createOutreachCandidateDraft(user.id, (await params).id) }, { status: 201 });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


