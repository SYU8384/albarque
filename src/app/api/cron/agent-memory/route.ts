import {NextRequest,NextResponse} from "next/server";
import {requireCronSecret} from "@/lib/server/route-envelope";
import {processAgentMemoryBatch} from "@/lib/server/agent-memory-maintenance";
export const runtime="nodejs";export const maxDuration=300;
// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request:NextRequest){
 const denied=requireCronSecret(request);if(denied)return denied;
 const body=await request.json().catch(()=>({}));
 if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>k!=="userId"))return NextResponse.json({error:"Invalid request."},{status:400});
 if(body.userId!==undefined&&(typeof body.userId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.userId)))return NextResponse.json({error:"Invalid owner."},{status:400});
 try{return NextResponse.json(await processAgentMemoryBatch(body.userId));}
 catch{return NextResponse.json({error:"Memory maintenance is temporarily unavailable."},{status:503});}
}
