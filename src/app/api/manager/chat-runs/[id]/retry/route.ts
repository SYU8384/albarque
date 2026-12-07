import { after, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { retryManagerChat,processManagerChatRun } from "@/lib/server/manager-chat-runs";
export const maxDuration=300;
export const POST=withRouteAuth(async(user,_request,context: { params: Promise<{ id: string }> })=>{const {id}=await context.params;try{const run=await retryManagerChat(user.id,id);after(async()=>{await processManagerChatRun(run.id);});return NextResponse.json({run},{status:202});}catch{return NextResponse.json({error:"This request cannot be safely retried. Review the conversation."},{status:409});}},{bearer:true});
