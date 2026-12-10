import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse } from "@/lib/server/extensions/api";
import { answerPrompt } from "@/lib/server/extensions/companion";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; recordId: string }> };

/** Answer Alba's evening question, or skip it with answer null. */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id, recordId } = await context.params;
  const body = await request.json().catch(() => null) as { answer?: unknown } | null;
  if (!body || (body.answer !== null && typeof body.answer !== "string")) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    await answerPrompt(await openForPage(request, user.id, id), recordId, body.answer as string | null);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
