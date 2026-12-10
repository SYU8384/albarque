import {randomUUID} from "node:crypto";
import {createSupabaseAdmin} from "./supabase-admin";
type DB=ReturnType<typeof createSupabaseAdmin>;
export async function productChatContext(userId:string,db:DB=createSupabaseAdmin()){
 const {data:session,error}=await db.from("agent_sessions").select("id,last_rotated_at").eq("user_id",userId).eq("kind","continuous_chat").order("updated_at",{ascending:false}).limit(1).maybeSingle();
 if(error)throw new Error("CHAT_CONTEXT_UNAVAILABLE");
 let query=db.from("manager_conversation_messages").select("id",{head:true,count:"exact"}).eq("user_id",userId);
 if(session?.last_rotated_at)query=query.gt("created_at",session.last_rotated_at);
 const {count,error:countError}=await query;
 if(countError)throw new Error("CHAT_CONTEXT_UNAVAILABLE");
 return {messageCount:Math.min(24,count??0),doctorWarnings:[],lastRotatedAt:session?.last_rotated_at??null};
}
export async function resetProductChatContext(userId:string,db:DB=createSupabaseAdmin()){
 const {data:session,error}=await db.from("agent_sessions").select("id").eq("user_id",userId).eq("kind","continuous_chat").order("updated_at",{ascending:false}).limit(1).maybeSingle();
 if(error)throw new Error("CHAT_CONTEXT_UNAVAILABLE");
 const at=new Date().toISOString();
 const result=session?await db.from("agent_sessions").update({last_rotated_at:at,message_count:0,doctor_warnings:[],updated_at:at}).eq("user_id",userId).eq("id",session.id):
 await db.from("agent_sessions").insert({id:randomUUID(),user_id:userId,kind:"continuous_chat",title:"Chat with Alba",description:"Product-owned recent conversation context",status:"monitoring",last_rotated_at:at,message_count:0,doctor_warnings:[],updated_at:at});
 if(result.error)throw new Error("CHAT_CONTEXT_UNAVAILABLE");
 return {operation:"rotate",messageCount:0,lastRotatedAt:at};
}
