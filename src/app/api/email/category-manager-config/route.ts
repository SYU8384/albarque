import { NextResponse } from "next/server";
import { listEmailTriageRuleSets, listEmailTriageRules } from "@/lib/server/email-triage-rules";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

const cacheHeaders = {
  "Cache-Control": "private, max-age=30, stale-while-revalidate=60",
  Vary: "Cookie"
};

export const GET = withRouteAuth(async (user) => {
  const startedAt = performance.now();
  const [rules, ruleSets] = await Promise.all([
    listEmailTriageRules(user.id),
    listEmailTriageRuleSets(user.id)
  ]);
  return NextResponse.json({ rules, ruleSets }, {
    headers: {
      ...cacheHeaders,
      "Server-Timing": "category-manager-config;dur=" + Math.round((performance.now() - startedAt) * 10) / 10
    }
  });
}, { mappers: [emailApiErrorResponse] });
