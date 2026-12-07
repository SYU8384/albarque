import { NextRequest, NextResponse } from "next/server";
import { createManagerConversation, listManagerConversations } from "@/lib/server/manager-conversations";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, request: NextRequest) => {
  const archived = request.nextUrl.searchParams.get("archived") === "1";
  return NextResponse.json({ conversations: await listManagerConversations(user.id, archived) });
}, { bearer: true });

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  await request.json().catch(() => ({}));
  return NextResponse.json({ conversation: await createManagerConversation(user.id) }, { status: 201 });
}, { bearer: true });
