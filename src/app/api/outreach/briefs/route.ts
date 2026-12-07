import { NextResponse } from "next/server";
import type { OutreachBriefInput } from "@/lib/opportunity-scout";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { createOutreachBrief, listOutreachBriefs, opportunityScoutStoreError } from "@/lib/server/opportunity-scout-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

const mappers = [opportunityScoutApiError, opportunityScoutStoreError];

export const GET = withRouteAuth(async (user) => {
  await requireOpportunityScoutAvailability();
  return NextResponse.json({ briefs: await listOutreachBriefs(user.id) });
}, { mappers });

export const POST = withRouteAuth(async (user, request) => {
  await requireOpportunityScoutAvailability();
  const payload = await request.json() as OutreachBriefInput;
  return NextResponse.json({ brief: await createOutreachBrief(user.id, payload) }, { status: 201 });
}, { bearer: true, mappers });
