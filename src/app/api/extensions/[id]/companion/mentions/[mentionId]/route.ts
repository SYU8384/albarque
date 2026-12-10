import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse } from "@/lib/server/extensions/api";
import { removeMention } from "@/lib/server/extensions/companion";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; mentionId: string }> };

/** Remove a chip Alba added; Alba won't add it again for that entry. Proposals stay in Approvals. */
export const DELETE = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id, mentionId } = await context.params;
  try {
    await removeMention(await openForPage(request, user.id, id), mentionId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
