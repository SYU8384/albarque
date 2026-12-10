import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { noStore } from "@/lib/server/extensions/api";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse } from "@/lib/server/extensions/api";
import { cleanTimeZone, type RecordData } from "@/lib/extensions/records";
import { companionSettings } from "@/lib/extensions/companion";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Records of one collection between two dates (a day the journal opens), newest first. */
export const GET = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const params = request.nextUrl.searchParams;
  const collection = params.get("collection"), from = params.get("from"), to = params.get("to");
  if (!collection || !from || !to || !DATE.test(from) || !DATE.test(to) || from > to) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const extension = await openForPage(request, user.id, id);
    if (!extension.records.collection(collection).dateField) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const records = await extension.records.list(collection, { from, to, limit: 200 });
    return NextResponse.json({ records }, noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});

/** Add a record from one of the extension's forms (a single-record collection is replaced). */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (typeof body?.collection !== "string" || !body.data || typeof body.data !== "object") return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const extension = await openForPage(request, user.id, id, { timeZone: cleanTimeZone(body.timeZone) });
    const collection = extension.records.collection(body.collection);
    const defaults: RecordData | undefined = collection.dateField ? { [collection.dateField]: extension.today } : undefined;
    let data = body.data as RecordData;
    const companion = extension.manifest.companion;
    if (companion?.collection === collection.id) {
      // The page writes only the user's own entries; a new one starts private when the user asked for that.
      const { [companion.fields.status]: _status, ...rest } = data;
      void _status;
      data = { ...rest, [companion.fields.author]: "you" };
      if (defaults) defaults[companion.fields.private] = companionSettings(extension.install.settings.companion).defaultPrivate;
    }
    const record = await extension.records.insert(collection.id, data, { source: { kind: "form" }, defaults });
    return NextResponse.json({ record }, { status: 201 });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
