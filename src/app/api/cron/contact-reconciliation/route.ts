import {NextRequest,NextResponse} from "next/server";
import {requireCronSecret} from "@/lib/server/route-envelope";
import {processContactReconciliation} from "@/lib/server/contact-reconciliation";
export const runtime="nodejs";
export const maxDuration=90;
// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request:NextRequest){const rejected=requireCronSecret(request,{allowInternalJobToken:true});if(rejected)return rejected;try{return NextResponse.json(await processContactReconciliation(1));}catch{return NextResponse.json({error:"Contact reconciliation could not complete."},{status:500});}}