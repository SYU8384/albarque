import { NextRequest, NextResponse } from "next/server";
import { processMemoryReconciliationJobs } from "@/lib/server/memory-reconciliation";
import { requireCronSecret } from "@/lib/server/route-envelope";
export const runtime = "nodejs";
export const maxDuration = 300;
export async function GET(request: NextRequest) {
  const rejected = requireCronSecret(request, { allowInternalJobToken: true });
  if (rejected) return rejected;
  try { return NextResponse.json(await processMemoryReconciliationJobs(1)); }
  catch { return NextResponse.json({ error: "Memory reconciliation could not complete." }, { status: 500 }); }
}
export async function POST(request: NextRequest) { return GET(request); }