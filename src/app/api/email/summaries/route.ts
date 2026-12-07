import { NextResponse } from "next/server";
import { generateEmailSummaryReport, listEmailSummaryReports } from "@/lib/server/email-summaries";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user) => {
  const reports = await listEmailSummaryReports(user.id);
  return NextResponse.json({ latest: reports[0] ?? null, reports });
}, { mappers: [emailApiErrorResponse] });

export const POST = withRouteAuth(async (user) => {
  return NextResponse.json({ report: await generateEmailSummaryReport(user.id) });
}, { mappers: [emailApiErrorResponse] });
