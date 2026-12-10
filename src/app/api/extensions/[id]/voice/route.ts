import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { ExtensionError } from "@/lib/server/extensions/store";
import { speechKind, transcribe, VOICE_MAX_BYTES } from "@/lib/server/extensions/transcribe";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

async function target() {
  if (process.env.ALBARQUE_DESKTOP !== "1") return null;
  const { localAiTarget } = await import("@/lib/server/local-ai");
  return localAiTarget().catch(() => null);
}

/** Whether voice entries work with the AI provider in Settings. */
export const GET = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  try {
    const extension = await openForPage(request, user.id, id);
    const allowed = extension.install.grantedPermissions.includes("ai");
    return NextResponse.json({ voice: allowed && speechKind(await target()) !== null }, noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});

/**
 * Writes down a voice entry (the ai permission). The body is a 16 kHz mono WAV
 * the page recorded; it goes to the user's AI provider once and is not kept.
 */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > VOICE_MAX_BYTES) return NextResponse.json({ error: "invalid", problems: ["recordings must be under 10 MB"] }, { status: 413 });
  try {
    const extension = await openForPage(request, user.id, id);
    if (!extension.install.grantedPermissions.includes("ai")) throw new ExtensionError("needs_consent", ["the extension may not use AI"]);
    const locale = request.nextUrl.searchParams.get("locale") ?? "en";
    const text = await transcribe(new Uint8Array(await request.arrayBuffer()), locale, await target());
    return NextResponse.json({ text }, noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
