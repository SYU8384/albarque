import { after, NextRequest, NextResponse } from "next/server";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { cancelOutreachRun, getOutreachRun, opportunityScoutStoreError } from "@/lib/server/opportunity-scout-store";
import { processOpportunityScoutRun } from "@/lib/server/opportunity-scout-worker";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  const { id } = await params;
  const run = await getOutreachRun(user.id, id);
  if (["queued", "running", "cancel_requested"].includes(run.status)) {
    after(() => processOpportunityScoutRun(user.id, id, { maxItems: 4, maxWallMs: 35_000 }).catch((error) => console.error("[opportunity-scout] continuation failed", error)));
  }
  return NextResponse.json({ run });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });

export const DELETE = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  const { id } = await params;
  return NextResponse.json({ run: await cancelOutreachRun(user.id, id) });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


