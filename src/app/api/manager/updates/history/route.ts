import { after, NextResponse } from "next/server";
import { getManagerUpdateThread } from "@/lib/server/manager-conversations";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { available, getUpdatesFeed } from "@/lib/server/manager-updates";
import { parseUpdatesCursor, preserveCalendarGapUpdates } from "@/lib/server/updates-history";
import { readUpdateThreadHistory } from "@/lib/server/update-threads";
export const runtime = "nodejs";
export const maxDuration = 300;
export const GET = withRouteAuth(async (user, request) => {
  let cursor;
  try { cursor = parseUpdatesCursor(request.nextUrl.searchParams.get("before")); }
  catch { return NextResponse.json({ error: "Invalid history cursor." }, { status: 400 }); }
  const thread = request.nextUrl.searchParams.get("message");
  if (thread) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread)) return NextResponse.json({ error: "Invalid update." }, { status: 400 });
    const feed = await getUpdatesFeed(user.id);
    return NextResponse.json({ messages: await getManagerUpdateThread(user.id, feed.conversation_id, thread) });
  }
  const feed = await getUpdatesFeed(user.id);
  const page = await readUpdateThreadHistory(user.id, feed.conversation_id, cursor);
  if (!cursor && !feed.paused) after(async () => {
    try { if (await available(user.id)) await preserveCalendarGapUpdates(user.id, feed.conversation_id); }
    catch { console.warn("[updates-history] Commitment discovery deferred."); }
  });
  return NextResponse.json({ ...page, readAt: feed.read_at });
}, { bearer: true });