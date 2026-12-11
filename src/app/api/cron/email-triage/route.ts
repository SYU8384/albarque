import { NextRequest, NextResponse } from "next/server";
import { runEmailTriagePipeline } from "@/lib/server/email-triage-pipeline";
import { runGmailInboundStep } from "@/lib/server/email-triage-drain";
import { parseCronLimit, requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) {
  return runEmailTriageCron(request);
}

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: NextRequest) {
  return runEmailTriageCron(request);
}

async function runEmailTriageCron(request: NextRequest) {
  const rejected = requireCronSecret(request, { allowInternalJobToken: true });
  if (rejected) return rejected;

  try {
    const payload = request.method === "POST"
      ? await request.json().catch(() => ({})) as { limit?: number; gmailOnly?: boolean }
      : {};
    const limit = parseCronLimit(payload.limit ?? request.nextUrl.searchParams.get("limit"), { fallback: 20, max: 20 });
    const gmailOnly = payload.gmailOnly === true || request.nextUrl.searchParams.get("gmailOnly") === "1";
    if (gmailOnly) return NextResponse.json(await runGmailInboundStep());

    return NextResponse.json(await runEmailTriagePipeline(limit));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
