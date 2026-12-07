import { NextRequest, NextResponse } from "next/server";
import { runManagerRoutines } from "@/lib/server/manager-routines-drain";
import { requireCronSecret } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  return runManagerRoutinesCron(request);
}

export async function POST(request: NextRequest) {
  return runManagerRoutinesCron(request);
}

// The steps, their order and their gates live in the shared drain; the host Background drain runs the same code.
async function runManagerRoutinesCron(request: NextRequest) {
  const rejected = requireCronSecret(request);
  if (rejected) return rejected;
  try {
    return NextResponse.json(await runManagerRoutines());
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
