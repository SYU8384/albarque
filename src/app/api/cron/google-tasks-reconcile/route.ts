import { NextRequest, NextResponse } from "next/server";
import { processCalendarDeleteOutbox, reconcileLinkedGoogleTasks } from "@/lib/server/task-integrations";
import { parseCronLimit, requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) { return run(request); }
// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: NextRequest) { return run(request); }

async function run(request: NextRequest) {
  const rejected = requireCronSecret(request, { missingSecretMessage: "A cron secret is required in production." });
  if (rejected) return rejected;
  try {
    const limit = parseCronLimit(request.nextUrl.searchParams.get("limit") ?? 50, { fallback: 50, max: 100 });
    const reconcile = await reconcileLinkedGoogleTasks(limit);
    const calendarDeletes = await processCalendarDeleteOutbox(limit);
    return NextResponse.json({ reconcile, calendarDeletes });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
