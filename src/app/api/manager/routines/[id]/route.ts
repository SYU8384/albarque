import { NextRequest, NextResponse } from "next/server";
import { getManagerRoutine, listManagerRoutineRuns, deleteManagerRoutine } from "@/lib/server/manager-routines";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { briefingScopeErrorResponse } from "@/lib/server/briefing-selection";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const routine = await getManagerRoutine(user.id, id);
  if (!routine) return NextResponse.json({ error: "Routine not found." }, { status: 404 });
  return NextResponse.json({ routine, runs: await listManagerRoutineRuns(user.id, id) });
}, { bearer: true, mappers: [briefingScopeErrorResponse] });

export const PATCH = withRouteAuth(async (_user, _request: NextRequest, _context: { params: Promise<{ id: string }> }) => NextResponse.json({ error: "Scheduled briefings have been retired." }, { status: 410 }), { bearer: true });

export const DELETE = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  try {
    const found = await deleteManagerRoutine(user.id, id);
    return found ? NextResponse.json({ deleted: true }) : NextResponse.json({ error: "Briefing not found." }, { status: 404 });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("This briefing is running")) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
}, { bearer: true });
