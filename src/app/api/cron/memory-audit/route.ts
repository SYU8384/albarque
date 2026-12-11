import { NextRequest, NextResponse } from "next/server";
import { runMemoryAuditPromotions } from "@/lib/server/memory-audit";
import { requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) {
  return runAudit(request);
}

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: NextRequest) {
  return runAudit(request);
}

async function runAudit(request: NextRequest) {
  const rejected = requireCronSecret(request, {
    secrets: [process.env.ALBARQUE_CRON_SECRET],
    missingSecretMessage: "ALBARQUE_CRON_SECRET is required in production."
  });
  if (rejected) return rejected;

  try {
    const result = await runMemoryAuditPromotions();
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
