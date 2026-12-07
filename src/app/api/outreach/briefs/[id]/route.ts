import { NextRequest, NextResponse } from "next/server";
import type { OutreachBriefInput } from "@/lib/opportunity-scout";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { deleteOutreachBrief, opportunityScoutStoreError, updateOutreachBrief } from "@/lib/server/opportunity-scout-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const PATCH = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  const { id } = await params;
  return NextResponse.json({ brief: await updateOutreachBrief(user.id, id, await request.json() as OutreachBriefInput) });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });

export const DELETE = withRouteAuth(async (user, request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireOpportunityScoutAvailability();
  const { id } = await params;
  await deleteOutreachBrief(user.id, id);
  return new NextResponse(null, { status: 204 });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


