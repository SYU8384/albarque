import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { cleanTimeZone } from "@/lib/extensions/records";
import { actOnTips, type TipAction } from "@/lib/server/extensions/option-tips";

export const runtime = "nodejs";
export const maxDuration = 120;

type Context = { params: Promise<{ id: string }> };

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").slice(0, 50) : null);

/** Parse the card's request; anything else is invalid. */
function tipAction(body: Record<string, unknown> | null): TipAction | null {
  if (body?.action === "later") return { action: "later" };
  if (body?.action === "keep") { const ids = strings(body.ids); return ids ? { action: "keep", ids } : null; }
  if (body?.action === "hide") { const keys = strings(body.keys); return keys?.length ? { action: "hide", keys } : null; }
  if (body?.action === "sort" && typeof body.key === "string") return { action: "sort", key: body.key };
  if (body?.action === "apply" && typeof body.key === "string" && Array.isArray(body.changes)) {
    const changes = body.changes.filter((c): c is { id: string; to: string } => Boolean(c) && typeof (c as { id?: unknown }).id === "string" && typeof (c as { to?: unknown }).to === "string").slice(0, 150);
    return { action: "apply", key: body.key, changes: changes.map((c) => ({ id: c.id, to: c.to })) };
  }
  if (body?.action === "move" && typeof body.from === "string" && typeof body.shop === "string") {
    return { action: "move", from: body.from, shop: body.shop, ...(typeof body.to === "string" ? { to: body.to } : {}), ...(typeof body.name === "string" ? { name: body.name } : {}) };
  }
  return null;
}

/**
 * The category suggestions card: `{ action: "hide", keys }` hides unused categories,
 * `{ action: "move", from, shop, to | name }` moves one shop's entries to another category
 * (or a new one called `name`) and remembers it, `{ action: "sort", key }` asks the AI for a
 * category per entry of a catch-all, `{ action: "apply", key, changes }` saves the ones the user
 * kept, `{ action: "keep", ids }` stops suggesting
 * those, and `{ action: "later" }` puts the card away until next month.
 */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const action = tipAction(body);
  if (!action) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    // The page's time zone decides which month the card belongs to.
    return NextResponse.json(await actOnTips(await openForPage(request, user.id, id, { timeZone: cleanTimeZone(body?.timeZone) }), action), noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
