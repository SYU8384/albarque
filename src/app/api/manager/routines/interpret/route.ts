import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const POST = withRouteAuth(async () => NextResponse.json({ error: "Scheduled briefings have been retired." }, { status: 410 }), { bearer: true });
