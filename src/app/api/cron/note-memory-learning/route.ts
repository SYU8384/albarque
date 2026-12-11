import { NextResponse } from "next/server";
import { drainNoteMemoryLearning } from "@/lib/server/note-memory-learning";
import { requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const maxDuration = 90;

// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request: Request) {
  const denied = requireCronSecret(request);
  if (denied) return denied;
  try {
    // One note per call fits this route's 90-second limit; the host drain takes several per run.
    return NextResponse.json(await drainNoteMemoryLearning(request.signal, { maxNotes: 1 }));
  } catch {
    return NextResponse.json({ error: "Note learning is temporarily unavailable." }, { status: 503 });
  }
}
