import {updatesEmailExclusion} from "@/lib/updates-promotions";
import {proactiveText} from "@/lib/proactive-email-policy";
import type {ChatMessage} from "@/lib/types";
import {createSupabaseAdmin} from "./supabase-admin";
type DB=ReturnType<typeof createSupabaseAdmin>;
async function promotionIds(userId:string,ids:string[],db:DB){
 if(!ids.length)return new Set<string>();
 const excluded=new Set<string>();
 for(let offset=0;offset<ids.length;offset+=100){
 const {data,error}=await db.from("email_messages").select("id,sender,subject,text_body,html_body,received_at,direction").eq("user_id",userId).in("id",[...new Set(ids.slice(offset,offset+100))]);
 if(error)throw new Error("UPDATES_PROMOTION_CHECK_UNAVAILABLE");
 for(const row of data??[])if(updatesEmailExclusion(row.subject??"",proactiveText({...row,text_body:row.text_body??""}),row.sender))excluded.add(row.id);
 }
 return excluded;
}
/** Presentation filtering takes effect for saved cards without deleting source mail or conversation history. */
export async function filterPromotionalUpdateMessages(userId:string,messages:ChatMessage[],db:DB){
 const source=(m:ChatMessage)=>m.proactive?.sourceMessageId??(m.updateFinding?.sources[0]?.type==="email"?m.updateFinding.sources[0].id:undefined);
 const excluded=await promotionIds(userId,messages.flatMap(m=>source(m)?[source(m)!]:[]),db);
 return messages.filter(m=>!source(m)||!excluded.has(source(m)!));
}
/** Background dismissal also fences already queued notifications. */
export async function retirePromotionalUpdates(userId:string,db:DB){
 const read=async(table:"manager_update_findings"|"manager_proactive_events",select:string)=>{
  const {data,error}=await db.from(table).select(select).eq("user_id",userId).is("dismissed_at",null).order("created_at",{ascending:false}).limit(250);
  if(error)throw new Error("UPDATES_PROMOTION_CHECK_UNAVAILABLE");return (data??[]) as unknown as Array<{id:string;message_id?:string;sources?:Array<{type:string;id:string}>}>;
 };
 const findings=await read("manager_update_findings","id,sources"),events=await read("manager_proactive_events","id,message_id");
 const connected=findings.flatMap(row=>{const refs=(row as unknown as {id:string;sources:Array<{type:string;id:string}>}).sources;return refs?.[0]?.type==="email"?[{id:row.id,message:refs[0].id}]:[];});
 const legacy=events.map(row=>({id:row.id,message:String((row as unknown as {message_id:string}).message_id)}));
 const excluded=await promotionIds(userId,[...connected,...legacy].map(row=>row.message),db);
 for(const [table,rows] of [["manager_update_findings",connected],["manager_proactive_events",legacy]] as const){
  const ids=rows.filter(row=>excluded.has(row.message)).map(row=>row.id);if(!ids.length)continue;
  const {error}=await db.from(table).update({dismissed_at:new Date().toISOString(),...(table==="manager_update_findings"?{dismissal_reason:"resolved"}:{})}).eq("user_id",userId).in("id",ids).is("dismissed_at",null);
  if(error)throw new Error("UPDATES_PROMOTION_CHECK_UNAVAILABLE");
 }
}
