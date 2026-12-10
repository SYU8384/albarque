import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { importStatementFile } from "@/lib/server/extensions/mail-matcher";
import { ExtensionError } from "@/lib/server/extensions/store";

export const runtime = "nodejs";
export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };
const MAX_TEXT = 1_000_000;

/**
 * `{ filename, text }`: a CSV or TSV file the user exported from a card or bank
 * website, already decoded to text by the page. Uses the extension's mail fields.
 */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (typeof body?.text !== "string" || !body.text.trim() || body.text.length > MAX_TEXT) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const filename = typeof body.filename === "string" ? body.filename.slice(0, 200) : "statement.csv";
  try {
    const extension = await openForPage(request, user.id, id);
    if (!extension.manifest.mail) throw new ExtensionError("not_found");
    return NextResponse.json(await importStatementFile(extension, filename, body.text), noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
