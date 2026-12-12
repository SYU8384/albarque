import { NextRequest, NextResponse } from "next/server";
import { syncPendingGmailInbound } from "@/lib/server/gmail-inbound";
import { requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) {
  return runGmailSyncCron(request);
}

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: NextRequest) {
  return runGmailSyncCron(request);
}

async function runGmailSyncCron(request: NextRequest) {
  const rejected = requireCronSecret(request);
  if (rejected) return rejected;

  try {
    const payload = request.method === "POST"
      ? await request.json().catch(() => ({})) as { maxMessages?: number }
      : {};
    const maxMessages = parseMaxMessages(payload.maxMessages ?? request.nextUrl.searchParams.get("maxMessages"));
    const results = await syncPendingGmailInbound({ maxMessages });
    return NextResponse.json({ results });
  } catch (error) {
    console.error("[gmail-sync cron] failed:", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "Gmail sync failed." }, { status: 500 });
  }
}

function parseMaxMessages(value: unknown): number | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.min(parsed, 200);
}