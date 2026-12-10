import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { companionPatch, companionSettings } from "@/lib/extensions/companion";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { saveCompanion } from "@/lib/server/extensions/store";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** Change Alba's part in a journal: on or off, private by default, Propose or Auto-write, evening time. */
export const PATCH = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const patch = companionPatch(await request.json().catch(() => null));
  if (!patch) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const extension = await openForPage(request, user.id, id);
    if (!extension.manifest.companion) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const install = await saveCompanion(user.id, id, { patch });
    return NextResponse.json({ settings: companionSettings(install.settings.companion) }, noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
