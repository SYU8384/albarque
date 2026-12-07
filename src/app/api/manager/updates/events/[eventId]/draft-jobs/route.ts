import { after, NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { enqueueProactiveDraft, listProactiveDraftJobs, processProactiveDraftJobs } from "@/lib/server/manager-updates-drafts";
export const runtime="nodejs";
export const maxDuration=180;
type Context={params:Promise<{eventId:string}>};
export const GET=withRouteAuth(async(user,_request:NextRequest,context:Context)=>NextResponse.json({jobs:await listProactiveDraftJobs(user.id,(await context.params).eventId)},{headers:{"Cache-Control":"no-store"}}));
export const POST=withRouteAuth(async(user,_request:NextRequest,context:Context)=>{
 const start=performance.now();
 try{
  const result=await enqueueProactiveDraft(user.id,(await context.params).eventId);
  if(result.job?.status==="queued")after(async()=>{await processProactiveDraftJobs(result.job!.id);});
  return NextResponse.json(result,{status:result.job?202:200,headers:{"Server-Timing":`draft-enqueue;dur=${Math.round(performance.now()-start)}`,"Cache-Control":"no-store"}});
 }catch(error){const message=error instanceof Error?error.message:"Could not queue this draft.";return NextResponse.json({error:message},{status:/not found/i.test(message)?404:/source changed/i.test(message)?409:400});}
});
