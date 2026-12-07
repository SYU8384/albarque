import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { requireAiAccess } from "@/lib/server/ai-capabilities";
import { draftCalendarEvents, validateCalendarIntakeRequest } from "@/lib/server/calendar-intake";

export const runtime = "nodejs";
export const maxDuration = 120;
const MAX_BYTES = 3_800_000;
export const POST = withRouteAuth(async (user, request) => {
  await requireAiAccess(user.id);
  const reader = request.body?.getReader();
  if (!reader) return NextResponse.json({ error: "Describe an event or attach a picture." }, { status: 400 });
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); return NextResponse.json({ error: "Use up to three smaller pictures." }, { status: 413 }); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let input;
  try { input = validateCalendarIntakeRequest(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid calendar request." }, { status: 400 }); }
  try { return NextResponse.json(await draftCalendarEvents(user.id, input, request.signal), { headers: { "Cache-Control": "no-store" } }); }
  catch { return NextResponse.json({ error: input.images.length ? "Picture reading is unavailable. Check that a verified image-capable chat model is configured, retry, or use Manual." : "Albarque could not prepare the event. Try again or use Manual." }, { status: 503 }); }
});
