import { after, NextRequest, NextResponse } from "next/server";
import { opportunityScoutApiError, requireOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { opportunityScoutStoreError, startOutreachRun } from "@/lib/server/opportunity-scout-store";
import { processOpportunityScoutRun } from "@/lib/server/opportunity-scout-worker";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  await requireOpportunityScoutAvailability();
  const payload = await request.json() as { briefId?: string; idempotencyKey?: string };
  if (!payload.briefId) return NextResponse.json({ error: "briefId is required." }, { status: 400 });
  const result = await startOutreachRun(user.id, payload.briefId, payload.idempotencyKey ?? request.headers.get("idempotency-key") ?? "");
  if (["queued", "running"].includes(result.run.status)) {
    after(() => processOpportunityScoutRun(user.id, result.run.id).catch((error) => console.error("[opportunity-scout] background run failed", error)));
  }
  return NextResponse.json(result, { status: 202 });
}, { bearer: true, mappers: [opportunityScoutApiError, opportunityScoutStoreError] });


