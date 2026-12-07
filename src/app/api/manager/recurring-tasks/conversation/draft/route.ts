import { NextResponse } from "next/server";
import { isAppLocale } from "@/lib/preferences";
import { AiAccessError } from "@/lib/server/ai-capabilities";
import { EmailServiceConfigError } from "@/lib/server/email-config";
import { EmailServiceConflictError } from "@/lib/server/email-service-types";
import { parseRunTarget } from "@/lib/server/recurring-run-conversation";
import { prepareRunReply } from "@/lib/server/recurring-run-reply";
import { recurringTasksEnabled } from "@/lib/server/recurring-tasks";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const maxDuration = 90;
export const POST = withRouteAuth(async (user, request) => {
  if (!recurringTasksEnabled()) return NextResponse.json({ error: "unavailable" }, { status: 404 });
  try {
    const body = await request.json();
    const target = parseRunTarget(body);
    if (typeof body.matchUrl !== "string" || !body.matchUrl || body.matchUrl.length > 4096) throw new Error("RUN_INVALID");
    const result = await prepareRunReply({ userId: user.id, target, matchUrl: body.matchUrl, turnKey: "source-button",
      locale: isAppLocale(body.locale) ? body.locale : "en", instruction: "Prepare a draft for the selected finding.", signal: request.signal });
    return NextResponse.json({ draft: result.drafts[0] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AiAccessError || error instanceof EmailServiceConfigError || error instanceof EmailServiceConflictError) {
      return NextResponse.json({ error: error.message }, { status: error instanceof AiAccessError ? error.status : error instanceof EmailServiceConflictError ? 409 : 503 });
    }
    const code = error instanceof Error ? error.message : "";
    const status = error instanceof SyntaxError || code === "RUN_INVALID" ? 400 : code === "RUN_MISSING" ? 404 : 503;
    return NextResponse.json({ error: status === 400 ? "invalid_request" : status === 404 ? "missing" : "draft_unavailable" }, { status });
  }
}, { bearer: true });
