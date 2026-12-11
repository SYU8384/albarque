import { NextRequest, NextResponse } from "next/server";
import { processSentEmailLearningJobs } from "@/lib/server/email-learning";
import { progressPendingGmailSentLearningBackfills } from "@/lib/server/gmail-inbound";
import { parseCronLimit, requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) { return run(request); }
// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: NextRequest) { return run(request); }

async function run(request: NextRequest) {
  const rejected = requireCronSecret(request, {
    allowInternalJobToken: true,
    missingSecretMessage: "A cron secret is required in production."
  });
  if (rejected) return rejected;

  try {
    const body = request.method === "POST" ? await request.json().catch(() => ({})) as { limit?: unknown } : {};
    const boundedLimit = parseCronLimit(body.limit ?? request.nextUrl.searchParams.get("limit") ?? 5, { fallback: 5, max: 20 });
    const [backfills, results] = await Promise.all([
      progressPendingGmailSentLearningBackfills(boundedLimit),
      processSentEmailLearningJobs(boundedLimit)
    ]);
    return NextResponse.json({ backfills, results });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
