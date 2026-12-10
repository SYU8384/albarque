import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse } from "@/lib/server/extensions/api";
import { decideAlbaEntry } from "@/lib/server/extensions/companion";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; recordId: string }> };

/** Keep or discard one of Alba's proposed entries; "always" keeps it and switches to Auto-write. */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id, recordId } = await context.params;
  const body = await request.json().catch(() => null) as { decision?: unknown } | null;
  const decision = body?.decision;
  if (decision !== "keep" && decision !== "discard" && decision !== "always") return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    await decideAlbaEntry(await openForPage(request, user.id, id), recordId, decision);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
