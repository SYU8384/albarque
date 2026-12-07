import { NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { getUpdatesState, getUpdatesUnread, patchUpdates } from "@/lib/server/manager-updates";
export const runtime = "nodejs";
export const GET = withRouteAuth(async (user, request: NextRequest) => {
  const timeZone = request.nextUrl.searchParams.get("timeZone") ?? undefined;
  try { if (timeZone) new Intl.DateTimeFormat("en", { timeZone }).format(); } catch { return NextResponse.json({ error: "Invalid timezone." }, { status: 400 }); }
  const locale = request.nextUrl.searchParams.get("locale") ?? undefined;
  const load = request.nextUrl.searchParams.get("view") === "unread" ? getUpdatesUnread : getUpdatesState;
  return NextResponse.json(await load(user.id, undefined, timeZone, locale));
}, { bearer: true });
export const PATCH = withRouteAuth(async (user, request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!body || !["pause", "resume", "read", "dismiss", "mute"].includes(body.action) ||
    (["dismiss", "mute"].includes(body.action) && (typeof body.eventId !== "string" || !uuid.test(body.eventId))) ||
    (body.action === "read" && (typeof body.messageId !== "string" || !uuid.test(body.messageId)))) return NextResponse.json({ error: "Invalid Updates action." }, { status: 400 });
  return NextResponse.json(await patchUpdates(user.id, body.action, body.eventId, body.messageId));
}, { bearer: true });
