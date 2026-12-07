import { NextRequest, NextResponse } from "next/server";
import { deleteManagerConversation, getManagerConversation, updateManagerConversation } from "@/lib/server/manager-conversations";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const result = await getManagerConversation(user.id, id, request.nextUrl.searchParams.get("archived") === "1");
  if (!result) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  return NextResponse.json(result);
}, { bearer: true });

export const PATCH = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const body = await request.json().catch(() => ({})) as { title?: unknown; pinned?: unknown; archived?: unknown };
  const patch = {
    ...(typeof body.title === "string" ? { title: body.title } : {}),
    ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
    ...(typeof body.archived === "boolean" ? { archived: body.archived } : {})
  };
  if (Object.keys(patch).length === 0) return NextResponse.json({ error: "No supported conversation update." }, { status: 400 });
  return NextResponse.json({ conversation: await updateManagerConversation(user.id, id, patch) });
}, { bearer: true });

export const DELETE = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  await deleteManagerConversation(user.id, id);
  return NextResponse.json({ ok: true });
}, { bearer: true });
