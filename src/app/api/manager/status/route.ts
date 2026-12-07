import {NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {getAiCapabilities} from "@/lib/server/ai-capabilities";
import {canStartAgentTask} from "@/lib/server/agent-task-routing";
export const runtime="nodejs";
export const GET=withRouteAuth(async user=>{
 const {available,reason,entitlement}=await getAiCapabilities(user.id);
 return NextResponse.json({available,reason,entitlement:entitlement??null,canStart:available&&await canStartAgentTask(user.id)});
},{fallback:{message:"Could not check AI availability."}});
