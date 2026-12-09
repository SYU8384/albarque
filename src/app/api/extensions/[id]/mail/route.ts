import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openExtension } from "@/lib/server/extensions/runtime";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { backfillExtensionMail, estimateBackfill, matchNewMail } from "@/lib/server/extensions/mail-matcher";
import { ExtensionError } from "@/lib/server/extensions/store";

export const runtime = "nodejs";
export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };
const DAYS = new Set([7, 30, 90]);

async function mailExtension(userId: string, id: string) {
  const extension = await openExtension(userId, id);
  if (!extension.manifest.mail) throw new ExtensionError("not_found");
  return extension;
}

/** How many older messages a backfill would read: `?days=7|30|90`. */
export const GET = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const days = Number(request.nextUrl.searchParams.get("days"));
  if (!DAYS.has(days)) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    return NextResponse.json({ estimate: await estimateBackfill(await mailExtension(user.id, id), days) }, noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});

/**
 * `{ action: "check" }` reads new mail now. `{ action: "backfill", days, after? }`
 * reads one batch of older mail; the page calls again with `next` until it is gone.
 */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  try {
    const extension = await mailExtension(user.id, id);
    if (body?.action === "check") return NextResponse.json(await matchNewMail(extension), noStore);
    if (body?.action === "backfill" && DAYS.has(Number(body.days))) {
      const after = typeof body.after === "string" && !Number.isNaN(Date.parse(body.after)) ? body.after : undefined;
      return NextResponse.json(await backfillExtensionMail(extension, { days: Number(body.days), after }), noStore);
    }
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
