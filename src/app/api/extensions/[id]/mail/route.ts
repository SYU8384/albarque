import { NextResponse, type NextRequest } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { openForPage } from "@/lib/server/extensions/lock";
import { extensionErrorResponse, noStore } from "@/lib/server/extensions/api";
import { backfillExtensionMail, estimateBackfill, matchNewMail, setStatementPassword } from "@/lib/server/extensions/mail-matcher";
import { ExtensionError } from "@/lib/server/extensions/store";
import { addSuggestedSenders, dismissSenders, suggestSenders } from "@/lib/server/extensions/sender-suggestions";

export const runtime = "nodejs";
export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };
const DAYS = new Set([7, 30, 90]);

async function mailExtension(request: NextRequest, userId: string, id: string) {
  const extension = await openForPage(request, userId, id);
  if (!extension.manifest.mail) throw new ExtensionError("not_found");
  return extension;
}

/**
 * How many older messages a backfill would read: `?days=7|30|90`. With `?suggest=1`, senders that
 * look like cards, banks, shops or subscriptions, from senders and subjects only.
 */
export const GET = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  if (request.nextUrl.searchParams.get("suggest") === "1") {
    try {
      return NextResponse.json(await suggestSenders(await mailExtension(request, user.id, id)), noStore);
    } catch (error) {
      return extensionErrorResponse(error);
    }
  }
  const days = Number(request.nextUrl.searchParams.get("days"));
  if (!DAYS.has(days)) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const extension = await mailExtension(request, user.id, id);
    return NextResponse.json({ estimate: await estimateBackfill(extension, days, { extrasOnly: request.nextUrl.searchParams.get("bills") === "1" }) }, noStore);
  } catch (error) {
    return extensionErrorResponse(error);
  }
});

/**
 * `{ action: "check" }` reads new mail now. `{ action: "backfill", days, after? }`
 * reads one batch of older mail; the page calls again with `next` until it is gone.
 * `{ action: "password", sender, password }` saves the password that opens a sender's
 * PDF statements (empty forgets it) and reads the locked ones again.
 * `{ action: "addSenders", senders: [{ address, label }] }` adds suggested senders the user ticked;
 * `{ action: "dismissSenders", addresses }` stops suggesting them.
 */
export const POST = withRouteAuth(async (user, request: NextRequest, context: Context) => {
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  try {
    const extension = await mailExtension(request, user.id, id);
    if (body?.action === "check") return NextResponse.json(await matchNewMail(extension), noStore);
    if (body?.action === "backfill" && DAYS.has(Number(body.days))) {
      const after = typeof body.after === "string" && !Number.isNaN(Date.parse(body.after)) ? body.after : undefined;
      const until = typeof body.until === "string" ? body.until : undefined;
      return NextResponse.json(await backfillExtensionMail(extension, { days: Number(body.days), after, extrasOnly: body.billsOnly === true, until }), noStore);
    }
    if (body?.action === "password" && typeof body.sender === "string" && typeof body.password === "string") {
      return NextResponse.json(await setStatementPassword(extension, body.sender, body.password), noStore);
    }
    if (body?.action === "addSenders" && Array.isArray(body.senders)) {
      return NextResponse.json(await addSuggestedSenders(extension, body.senders as { address: string; label?: string }[]), noStore);
    }
    if (body?.action === "dismissSenders" && Array.isArray(body.addresses)) {
      return NextResponse.json(await dismissSenders(extension, body.addresses.slice(0, 100)), noStore);
    }
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  } catch (error) {
    return extensionErrorResponse(error);
  }
});
