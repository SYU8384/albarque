import { NextRequest,NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/server/route-envelope";
import { processProactiveDraftJobs } from "@/lib/server/manager-updates-drafts";
export const runtime="nodejs";
export const maxDuration=180;
export async function GET(request:NextRequest){const rejected=requireCronSecret(request);if(rejected)return rejected;return NextResponse.json({results:await processProactiveDraftJobs()});}
