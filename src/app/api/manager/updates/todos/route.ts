import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { saveUpdateTodo, UpdateTodoError } from "@/lib/server/update-todos";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request) => {
  const input: unknown = await request.json().catch(() => null);
  return NextResponse.json({ task: await saveUpdateTodo(user.id, input) });
}, {
  mappers: [
    error => error instanceof UpdateTodoError
      ? { status: error.status, body: { error: error.message } }
      : undefined,
  ],
});
