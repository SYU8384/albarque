import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { catalogExtension } from "@/lib/server/extensions/catalog";
import { listInstalls } from "@/lib/server/extensions/store";
import { calendarLayerDays, extensionState, openExtension } from "@/lib/server/extensions/runtime";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { cleanTimeZone } from "@/lib/extensions/records";

export const runtime = "nodejs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Calendar layers of ready extensions (such as Diary) for the days on screen.
 * Read-only: the Calendar shows a mark per day and links into the extension.
 */
export const GET = withRouteAuth(async (user, request: NextRequest) => {
  const params = request.nextUrl.searchParams;
  const from = params.get("from"), to = params.get("to");
  if (!from || !to || !DATE.test(from) || !DATE.test(to) || from > to || Date.parse(to) - Date.parse(from) > 62 * 864e5) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const timeZone = cleanTimeZone(params.get("tz"));
    const installs = await listInstalls(user.id);
    const layers = [];
    for (const install of installs) {
      const manifest = catalogExtension(install.extensionId);
      if (!manifest?.calendarLayer || extensionState(manifest, install) !== "ready") continue;
      const context = await openExtension(user.id, manifest.id, { timeZone });
      const mark = manifest.collections.find((c) => c.id === manifest.calendarLayer!.collection)?.fields.find((f) => f.name === manifest.calendarLayer!.fields.mark);
      layers.push({
        extensionId: manifest.id, slug: manifest.toolPrefix, label: manifest.calendarLayer.label, icons: mark?.optionIcons ?? {},
        days: await calendarLayerDays(context, from, to),
      });
    }
    return NextResponse.json({ layers }, noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
