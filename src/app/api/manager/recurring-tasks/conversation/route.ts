import { NextResponse } from "next/server";
import { parseRunTarget, resolveRunConversation } from "@/lib/server/recurring-run-conversation";
import { isAppLocale } from "@/lib/preferences";
import { recurringTasksEnabled } from "@/lib/server/recurring-tasks";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const POST = withRouteAuth(async (user, request) => {
  if (!recurringTasksEnabled()) return NextResponse.json({ error: "unavailable" }, { status: 404 });
  try {
    const body = await request.json();
    const target = parseRunTarget(body);
    if (body.create !== undefined && typeof body.create !== "boolean") throw new Error("RUN_INVALID");
    const result = await resolveRunConversation(user.id, target, isAppLocale(body.locale) ? body.locale : "en", body.create !== false);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    const status = error instanceof SyntaxError || code === "RUN_INVALID" ? 400 : code === "RUN_MISSING" ? 404 : 503;
    return NextResponse.json({ error: status === 400 ? "invalid_request" : status === 404 ? "missing" : "run_conversation_unavailable" }, { status });
  }
}, { bearer: true });
