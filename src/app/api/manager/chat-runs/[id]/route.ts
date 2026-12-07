import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { listManagerChatRuns } from "@/lib/server/manager-chat-runs";
export const GET=withRouteAuth(async(user,_request,context: { params: Promise<{ id: string }> })=>{const {id}=await context.params;const [run]=await listManagerChatRuns(user.id,undefined,id);return NextResponse.json(run?{run}:{error:"Run not found."},{status:run?200:404});},{bearer:true});
