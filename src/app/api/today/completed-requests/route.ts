import { NextResponse } from "next/server";
import { listCompletedEmailRequests } from "@/lib/server/email-stale-requests";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user) =>
  NextResponse.json({ requests: await listCompletedEmailRequests(user.id) }),
  { fallback: { message: "Completed requests are unavailable. Try again." } });
