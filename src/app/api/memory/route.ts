import { getNotebookState } from "@/lib/server/memory-notebook";
import { NextResponse } from "next/server";
import { getMemoryDashboard } from "@/lib/server/canonical-memory";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user) => {
  const [dashboard, notebook] = await Promise.all([getMemoryDashboard(user.id), getNotebookState(user.id)]);
  return NextResponse.json({ dashboard: { ...dashboard, notebook } });
});
