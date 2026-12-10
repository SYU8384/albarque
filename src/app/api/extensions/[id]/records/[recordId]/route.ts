import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openExtension } from "@/lib/server/extensions/runtime";
import { extensionErrorResponse } from "@/lib/server/extensions/api";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; recordId: string }> };

/** Delete one record, from a list in the extension's views. */
export const DELETE = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id, recordId } = await context.params;
  const collection = request.nextUrl.searchParams.get("collection");
  if (!collection) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const extension = await openExtension(user.id, id, { allowDisabled: true });
    extension.records.collection(collection);
    await extension.records.remove(collection, recordId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
