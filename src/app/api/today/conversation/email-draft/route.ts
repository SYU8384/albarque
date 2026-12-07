import { NextResponse } from "next/server";
import { isAppLocale } from "@/lib/preferences";
import { generateTodayEmailDraft } from "@/lib/server/today-email-draft";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const maxDuration = 60;

export const POST = withRouteAuth(async (user, request) => {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object") throw new Error("TODAY_REVIEW_INVALID");
    const suggestion = await generateTodayEmailDraft(user.id, body.target, isAppLocale(body.locale) ? body.locale : "en", request.signal, undefined, body.subjectOnly === true);
    return NextResponse.json({ suggestion }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    const status = code === "TODAY_REVIEW_INVALID" || error instanceof SyntaxError ? 400
      : code === "TODAY_REVIEW_NOT_FOUND" ? 404 : 503;
    return NextResponse.json({ error: "Could not prepare an email draft." }, { status });
  }
}, { bearer: true });
