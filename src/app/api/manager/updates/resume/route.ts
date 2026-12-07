import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { resumePausedWorkflows } from "@/lib/server/automatic-workflow-resume";

export const runtime = "nodejs";

/** Resume automatic AI work that paused after repeated failures. */
export const POST = withRouteAuth(async (user) => NextResponse.json(await resumePausedWorkflows(user.id)));
