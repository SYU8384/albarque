import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { listProactiveDraftJobs } from "@/lib/server/manager-updates-drafts";
export const GET=withRouteAuth(async user=>NextResponse.json({jobs:await listProactiveDraftJobs(user.id)},{headers:{"Cache-Control":"no-store"}}));
