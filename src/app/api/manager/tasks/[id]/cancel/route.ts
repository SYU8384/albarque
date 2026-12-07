import {NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {cancelAgentTask} from "@/lib/server/agent-background-tasks";
export const runtime="nodejs";
export const POST=withRouteAuth(async(user,_request:NextRequest,context:{params:Promise<{id:string}>})=>{
 try{await cancelAgentTask(user.id,(await context.params).id);return NextResponse.json({ok:true});}
 catch(error){const code=error instanceof Error?error.message:"TASK_UNAVAILABLE";return NextResponse.json({error:code==="TASK_NOT_FOUND"?"Task not found.":"Could not cancel this task.",code},{status:code==="TASK_NOT_FOUND"?404:code==="TASK_INVALID_INPUT"?400:503});}
},{bearer:true});
