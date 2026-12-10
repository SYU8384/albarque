import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openExtension, resolveView } from "@/lib/server/extensions/runtime";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { cleanTimeZone } from "@/lib/extensions/records";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; view: string }> };

/** One of the extension's views, filled from its records for the device's local day. */
export const GET = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id, view } = await context.params;
  const params = request.nextUrl.searchParams;
  try {
    const extension = await openExtension(user.id, id, { timeZone: cleanTimeZone(params.get("tz")) });
    const locale = ["en", "zh-CN", "ja"].includes(params.get("locale") ?? "") ? params.get("locale")! : "en";
    const period = params.get("period") === "30" ? 30 : 7;
    return NextResponse.json(await resolveView({ ...extension, period }, view, locale), noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
