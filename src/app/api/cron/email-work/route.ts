import { NextRequest, NextResponse } from "next/server";
import { processEmailWorkExtractionJobs } from "@/lib/server/email-work-store";
import { parseCronLimit, requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return runEmailWorkCron(request);
}

export async function POST(request: NextRequest) {
  return runEmailWorkCron(request);
}

async function runEmailWorkCron(request: NextRequest) {
  const rejected = requireCronSecret(request);
  if (rejected) return rejected;

  try {
    const payload = request.method === "POST"
      ? await request.json().catch(() => ({})) as { limit?: number }
      : {};
    const limit = parseCronLimit(payload.limit ?? request.nextUrl.searchParams.get("limit"), { fallback: 5, max: 20 });
    return NextResponse.json({ results: await processEmailWorkExtractionJobs(limit) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
