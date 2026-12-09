import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openExtension } from "@/lib/server/extensions/runtime";
import { extensionErrorResponse } from "@/lib/server/extensions/api";
import { cleanTimeZone } from "@/lib/extensions/records";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** Add a record from one of the extension's forms (a single-record collection is replaced). */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (typeof body?.collection !== "string" || !body.data || typeof body.data !== "object") return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const extension = await openExtension(user.id, id, { timeZone: cleanTimeZone(body.timeZone) });
    const collection = extension.records.collection(body.collection);
    const defaults = collection.dateField ? { [collection.dateField]: extension.today } : undefined;
    const record = await extension.records.insert(collection.id, body.data, { source: { kind: "form" }, defaults });
    return NextResponse.json({ record }, { status: 201 });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
