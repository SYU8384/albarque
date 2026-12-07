import { NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { AiAccessError, requireAiAccess } from "@/lib/server/ai-capabilities";
import { updateData } from "@/lib/server/connected-updates";
import { connectedUpdatesBackfillsAvailable } from "@/lib/server/connected-updates-discovery";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";

export const runtime="nodejs";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timestamp=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/;
const requestErrors:Record<string,number>={invalid_window:400,not_allowed:403,request_conflict:409,request_limit:429};
const error=(code:string,status:number)=>NextResponse.json({error:code},{status});

export const POST=withRouteAuth(async(user,request:NextRequest)=>{
 if(!connectedUpdatesBackfillsAvailable())return error("backfill_unavailable",503);
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
  return error("json_required",415);
 const body=await request.json().catch(()=>null);
 const isTimestamp=(value:unknown)=>typeof value==="string"&&timestamp.test(value)&&Number.isFinite(Date.parse(value));
 if(typeof body?.requestId!=="string"||!uuid.test(body.requestId)
  ||typeof body?.accountId!=="string"||!uuid.test(body.accountId)
  ||!isTimestamp(body.from)||!isTimestamp(body.through))return error("invalid_request",400);
 const db=createSupabaseAdmin();
 try{
  await requireAiAccess(user.id,db);
  const result=await updateData<string>(db.rpc("om_request_connected_backfill",{
   p_user:user.id,p_id:body.requestId,p_account:body.accountId,p_start:body.from,p_end:body.through,
  }));
  if(result==="accepted")return NextResponse.json({id:body.requestId},{status:202});
  if(result&&Object.hasOwn(requestErrors,result))return error(result,requestErrors[result]);
 }catch(cause){
  if(cause instanceof AiAccessError)return error(cause.code,cause.status);
 }
 return error("backfill_unavailable",503);
});

async function readStatus(owner:string,request:NextRequest,cancel:boolean){
 const id=request.nextUrl.searchParams.get("id");
 if(!id||!uuid.test(id))return error("invalid_request",400);
 try{
  const result=await updateData(createSupabaseAdmin().rpc("om_connected_backfill_status",{p_user:owner,p_id:id,p_cancel:cancel}));
  return result?NextResponse.json(result,{headers:{"Cache-Control":"no-store"}}):error("backfill_not_found",404);
 }catch{
  return error("backfill_unavailable",503);
 }
}

export const GET=withRouteAuth((user,request:NextRequest)=>readStatus(user.id,request,false));
export const DELETE=withRouteAuth((user,request:NextRequest)=>readStatus(user.id,request,true));
