import { NextRequest, NextResponse } from "next/server";
import { processEmailActionJobs } from "@/lib/server/email-action-jobs";
import { parseCronLimit, requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return runEmailActionsCron(request);
}

export async function POST(request: NextRequest) {
  return runEmailActionsCron(request);
}

async function runEmailActionsCron(request: NextRequest) {
  const rejected = requireCronSecret(request);
  if (rejected) return rejected;

  try {
    const payload = request.method === "POST"
      ? await request.json().catch(() => ({})) as { limit?: number }
      : {};
    const limit = parseCronLimit(payload.limit ?? request.nextUrl.searchParams.get("limit"), { fallback: 10, max: 50 });
    return NextResponse.json(await processEmailActionJobs(limit));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
