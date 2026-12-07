import { AiAccessError } from "@/lib/server/ai-capabilities";
import { after, NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { enqueueManagerChat, listManagerChatRuns, processManagerChatRun } from "@/lib/server/manager-chat-runs";
export const runtime="nodejs";
export const maxDuration=300;
export const GET=withRouteAuth(async user=>NextResponse.json({runs:await listManagerChatRuns(user.id)},{headers:{"Cache-Control":"no-store"}}),{bearer:true});
export const POST=withRouteAuth(async(user,request:NextRequest)=>{
 try {const run=await enqueueManagerChat(user.id,await request.json());if(run.status==="queued")after(async()=>{await processManagerChatRun(run.id);});return NextResponse.json({run},{status:202});}
 catch(error){if(error instanceof AiAccessError)return NextResponse.json({error:error.message,code:error.code},{status:error.status});const code=error instanceof Error?error.message:"";const status=code==="CHAT_ALREADY_ACTIVE"||code==="CHAT_REQUEST_CONFLICT"?409:code==="CHAT_CONVERSATION_NOT_FOUND"||code==="CHAT_REPLY_NOT_FOUND"?404:code==="CHAT_INVALID_INPUT"?400:503;return NextResponse.json({error:status===409?"A request is already active or its request ID conflicts. Refresh the conversation.":status===400?"Invalid chat request.":status===404?"Conversation or reply target not found.":"Could not accept the request. Retry with the same request ID.",code:status===503?"chat_admission_unavailable":code},{status});}
},{bearer:true});
