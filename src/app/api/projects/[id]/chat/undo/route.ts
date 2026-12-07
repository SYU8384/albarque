import { NextResponse } from "next/server";
import { undoProjectChat } from "@/lib/server/project-chat";
import { ProjectInputError, projectUuid } from "@/lib/server/project-correspondence";
import { withRouteAuth } from "@/lib/server/route-envelope";
export const POST = withRouteAuth(async (user, request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params, input = await request.json().catch(() => null);
  if (!projectUuid.test(id) || !input || !projectUuid.test(String(input.updateId))) return NextResponse.json({ error: "Invalid update." }, { status: 400 });
  await undoProjectChat(user.id, id, input.updateId);
  return NextResponse.json({ undone: true });
}, { mappers: [error => error instanceof ProjectInputError ? { status: error.status, body: { error: error.message } } : undefined], fallback: { message: "This update could not be undone." } });
