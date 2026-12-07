import { NextRequest, NextResponse } from "next/server";
import { getOpportunityScoutAvailability } from "@/lib/server/opportunity-scout-access";
import { processActiveOpportunityScoutRuns } from "@/lib/server/opportunity-scout-worker";
import { requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export async function GET(request: NextRequest) { return run(request); }
export async function POST(request: NextRequest) { return run(request); }

async function run(request: NextRequest) {
  const rejected = requireCronSecret(request);
  if (rejected) return rejected;
  const availability = await getOpportunityScoutAvailability();
  if (!availability.ready) return NextResponse.json({ error: availability.message, status: availability.status }, { status: 503 });
  try {
    const payload = request.method === "POST" ? await request.json().catch(() => ({})) as { limit?: number } : {};
    const requestedLimit = request.method === "POST" ? payload.limit : request.nextUrl.searchParams.get("limit");
    return NextResponse.json({ results: await processActiveOpportunityScoutRuns(Math.min(Math.max(Number(requestedLimit ?? 5) || 5, 1), 20)) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
