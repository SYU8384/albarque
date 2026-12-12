// NOTE: deliberately not migrated to withRouteAuth — auth is conditional
// (internal job token OR the signed-in owner), which the wrapper does not model.
// See PR #40 / route-envelope.ts.
import { NextRequest, NextResponse } from "next/server";
import {
  emailWorkApiErrorResponse,
  getEmailWorkExtractionOperatorMetrics,
  processEmailWorkExtractionJobs
} from "@/lib/server/email-work-store";
import { authApiErrorResponse, requireAuthenticatedUser } from "@/lib/server/supabase-server";

export const runtime = "nodejs";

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
    const since = request.nextUrl.searchParams.get("since") ?? undefined;
    if (since && Number.isNaN(new Date(since).getTime())) {
      return NextResponse.json({ error: "Invalid since. Use an ISO-8601 date or timestamp." }, { status: 400 });
    }
    return NextResponse.json({ metrics: await getEmailWorkExtractionOperatorMetrics({ since }) });
  } catch (error) {
    const authResponse = authApiErrorResponse(error);
    if (authResponse) return NextResponse.json(authResponse.body, { status: authResponse.status });
    const response = emailWorkApiErrorResponse(error);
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
    const payload = (await request.json().catch(() => ({}))) as { limit?: number; messageId?: string };
    return NextResponse.json({
      results: await processEmailWorkExtractionJobs(parseLimit(payload.limit), undefined, { messageId: payload.messageId })
    });
  } catch (error) {
    const authResponse = authApiErrorResponse(error);
    if (authResponse) return NextResponse.json(authResponse.body, { status: authResponse.status });
    const response = emailWorkApiErrorResponse(error);
    return NextResponse.json(response.body, { status: response.status });
  }
}

function parseLimit(value: unknown) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(Math.max(Math.floor(numeric), 1), 20) : 5;
}
