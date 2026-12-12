import { NextResponse, type NextRequest } from "next/server";
import { requireCronSecret } from "@/lib/server/route-envelope";
import { processDueEmailSends } from "@/lib/server/email-send-queue";
export const runtime = "nodejs";
export const maxDuration = 300;
// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) {
  const rejected = requireCronSecret(request);
  if (rejected) return rejected;
  try { return NextResponse.json(await processDueEmailSends()); }
  catch { return NextResponse.json({ error: "Queued-send processing failed. Claimed sends will not be retried automatically." }, { status: 500 }); }
}
