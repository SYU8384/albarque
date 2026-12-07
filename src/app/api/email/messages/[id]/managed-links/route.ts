import { NextRequest, NextResponse } from "next/server";
import { listManagedLinksForEmail } from "@/lib/server/email-work-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, _request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  return NextResponse.json(await listManagedLinksForEmail(user.id, id));
});
