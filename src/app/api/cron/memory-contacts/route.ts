import {NextRequest,NextResponse} from "next/server";
import {requireCronSecret} from "@/lib/server/route-envelope";
import {processMemoryContactJobs} from "@/lib/server/memory-contact-proposals";
export const runtime="nodejs"; export const maxDuration=300;
export async function GET(request:NextRequest){const rejected=requireCronSecret(request,{allowInternalJobToken:true});if(rejected)return rejected;try{return NextResponse.json(await processMemoryContactJobs(1));}catch{return NextResponse.json({error:"Contact suggestions could not complete."},{status:500});}}
export async function POST(request: NextRequest) { return GET(request); }
