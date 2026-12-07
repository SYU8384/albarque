import { NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { getProactiveActions, prepareProactiveAction, confirmProactiveAction } from "@/lib/server/manager-updates-actions";
export const runtime="nodejs";
export const maxDuration=180;
type Context={params:Promise<{eventId:string}>};
function failure(error:unknown) {
 const message=error instanceof Error?error.message:"Could not load this action.";
 return NextResponse.json({error:message},{status:/not found/i.test(message)?404:/changed|newer email|another contact/i.test(message)?409:400});
}
export const GET=withRouteAuth(async(user,_request:NextRequest,context:Context)=>{
 try{return NextResponse.json(await getProactiveActions(user.id,(await context.params).eventId),{headers:{"Cache-Control":"no-store"}});}catch(error){return failure(error);}
});
export const POST=withRouteAuth(async(user,request:NextRequest,context:Context)=>{
 const body=await request.json().catch(()=>null);
 if(body && (body.acceptedMutationIds!==undefined&&(!Array.isArray(body.acceptedMutationIds)||body.acceptedMutationIds.length>20||body.acceptedMutationIds.some((v:unknown)=>typeof v!=="string")) || body.linkContactId!==undefined&&typeof body.linkContactId!=="string" || body.linkProjectId!==undefined&&typeof body.linkProjectId!=="string" || body.updateProject!==undefined&&typeof body.updateProject!=="boolean"))return NextResponse.json({error:"Invalid action request."},{status:400});
 if(!body || !["prepare","confirm"].includes(body.stage)||typeof body.actionId!=="string"||body.actionId.length>200 || (body.fields!==undefined&&(!body.fields||Array.isArray(body.fields)||typeof body.fields!=="object")) || (body.acceptedDependencyProposalIds!==undefined&&(!Array.isArray(body.acceptedDependencyProposalIds)||body.acceptedDependencyProposalIds.length>20||body.acceptedDependencyProposalIds.some((v:unknown)=>typeof v!=="string")))) return NextResponse.json({error:"Invalid action request."},{status:400});
 try{
  const eventId=(await context.params).eventId;
  return NextResponse.json(body.stage==="prepare"?await prepareProactiveAction(user.id,eventId,body.actionId):await confirmProactiveAction(user.id,eventId,body.actionId,body));
 }catch(error){return failure(error);}
});
