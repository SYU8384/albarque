// NOTE: deliberately not migrated to withRouteAuth — auth is conditional
// (internal job token OR the signed-in owner), which the wrapper does not model.
// See PR #40 / route-envelope.ts.
import { NextRequest, NextResponse } from "next/server";
import {
  getEmailTriageOperatorMetrics,
  getEmailTriageWorkerHealth,
  processEmailTriageRuleJobs
} from "@/lib/server/email-triage";
import { runTriageWorkersStep } from "@/lib/server/email-triage-drain";
import { processConfiguredEmailTriageWorkers } from "@/lib/server/email-triage-worker-pools";
import { advancePendingCategoryInterpretations } from "@/lib/server/email-category-interpretation-lifecycle";
import { getEmailTriageRuntimeSettings } from "@/lib/server/email-triage-runtime-settings";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { authApiErrorResponse, requireAuthenticatedUser } from "@/lib/server/supabase-server";

export const runtime = "nodejs";
export const maxDuration = 300;

function hasInternalToken(request: NextRequest) {
  const expected = process.env.ALBARQUE_INTERNAL_JOB_TOKEN?.trim();
  if (!expected) return false;
  return request.headers.get("x-albarque-job-token") === expected;
}

// Auth: checks the caller with requireAuthenticatedUser.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) {
  try {
    if (!hasInternalToken(request)) {
      await requireAuthenticatedUser();
    }
    if (request.nextUrl.searchParams.get("view") === "health") {
      return NextResponse.json({ metrics: { jobs: await getEmailTriageWorkerHealth() } });
    }
    const since = request.nextUrl.searchParams.get("since") ?? undefined;
    if (since && Number.isNaN(new Date(since).getTime())) {
      return NextResponse.json({ error: "Invalid since. Use an ISO-8601 date or timestamp." }, { status: 400 });
    }
    return NextResponse.json({ metrics: await getEmailTriageOperatorMetrics({ since }) });
  } catch (error) {
    const authResponse = authApiErrorResponse(error);
    if (authResponse) return NextResponse.json(authResponse.body, { status: authResponse.status });
    const response = emailApiErrorResponse(error);
    return NextResponse.json(response.body, { status: response.status });
  }
}

// Auth: checks the caller with requireAuthenticatedUser.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: NextRequest) {
  try {
    if (!hasInternalToken(request)) {
      await requireAuthenticatedUser();
    }
    const payload = (await request.json().catch(() => ({}))) as { limit?: number; triageOnly?: boolean };
    const limit = parseLimit(payload.limit);
    // The regular recovery pass; the host Background drain runs the same step.
    if (payload.triageOnly === true) return NextResponse.json(await runTriageWorkersStep(limit));
    const settings = await getEmailTriageRuntimeSettings();
    const [triageResults, lifecycleResults, ruleResults] = await Promise.all([
      processConfiguredEmailTriageWorkers(),
      advancePendingCategoryInterpretations(limit),
      processEmailTriageRuleJobs(limit)
    ]);
    const { compileResults, previewResults: policyResults, stalledResults } = lifecycleResults;
    return NextResponse.json({ workerRuns: triageResults, compileResults, policyResults, stalledResults, ruleResults, settings });
  } catch (error) {
    const authResponse = authApiErrorResponse(error);
    if (authResponse) return NextResponse.json(authResponse.body, { status: authResponse.status });
    const response = emailApiErrorResponse(error);
    return NextResponse.json(response.body, { status: response.status });
  }
}

function parseLimit(value: unknown) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(Math.max(Math.floor(numeric), 1), 100) : 5;
}
