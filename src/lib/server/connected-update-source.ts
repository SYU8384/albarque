import { createSupabaseAdmin } from "./supabase-admin";
import { detectEmailLanguage } from "@/lib/email-language";
import { proactiveText } from "@/lib/proactive-email-policy";
import { defaultUpdatesPreferences, parseUpdatesPreferences, relevantUpdatePassages, type UpdateEvidenceSource, type UpdatesPreferences, type UpdateSourceType } from "@/lib/updates-policy";

/**
 * What every kind of Update needs from the database before it can assess or publish: the owner's
 * settings, a source snapshot, and the plain "throw on a failed query" read. It sits below the Update
 * kinds (connected sources, calendar consistency, schedule risk, calendar review) and imports none
 * of them, so each kind imports this and `connected-updates` imports the kinds, with no cycle.
 */
type DB = ReturnType<typeof createSupabaseAdmin>;
export type ConnectedSettings = { user_id:string; paused:boolean; locale:string; time_zone:string; watch_after:string; connected_scanned_at?:string; connected_preferences:UpdatesPreferences };
export type Snapshot = {type:UpdateSourceType;id:string;version:string;document:Record<string,unknown>};
export async function updateData<T>(q:PromiseLike<{data:T|null;error:{message:string}|null}>):Promise<T|null> {
 const {data,error}=await q;if(error)throw new Error(error.message);return data;
}
export const multi=()=>process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true";
export async function connectedSettings(userId:string,db:DB=createSupabaseAdmin()):Promise<ConnectedSettings> {
 await updateData(db.rpc("om_ensure_proactive",{p_user_id:userId}));
 const row=await updateData(db.from("manager_proactive_settings").select("*").eq("user_id",userId).single()) as unknown as ConnectedSettings;
 return {...row,connected_preferences:parseUpdatesPreferences(row.connected_preferences)??defaultUpdatesPreferences};
}
export async function getConnectedUpdateSource(userId:string,type:UpdateSourceType,id:string,db:DB=createSupabaseAdmin()) {
 const result=await updateData(db.rpc("om_connected_update_source",{p_user:userId,p_type:type,p_id:id,p_multi:multi()})) as unknown as Snapshot|null;
 if(!result || type!=="email")return result;
 // Eligibility and the full-source/account revision come from the canonical RPC.
 // Read the owned full body only after that gate, before selecting exact passages.
 // The version still fences the entire original email, including material beyond 12k.
 const raw=await updateData<{text_body:string|null;html_body:string|null}>(db.from("email_messages").select("text_body,html_body").eq("user_id",userId).eq("id",id).maybeSingle());
 if(!raw)return null;
 const d=result.document;
 const plain=proactiveText({id,sender:String(d.sender??""),subject:String(d.subject??""),received_at:String(d.received_at??""),direction:String(d.direction??"incoming"),text_body:raw.text_body??"",html_body:raw.html_body});
 return {...result,document:{...d,text_body:plain,html_body:raw.html_body,truncated:false}};
}

export function documentSource(s:Snapshot):UpdateEvidenceSource {
 const d=s.document;
 const body=Object.entries(d).filter(([k,v])=>k!=="html_body" && v!==null && v!=="" && v!==undefined).map(([k,v])=>`${k}: ${typeof v==="string"?v:JSON.stringify(v)}`).join("\n");
 const links=Object.entries(d).filter(([k,v])=>typeof v==="string" && /^(source_email_message_id|project_id|calendar_item_id|source_id)$/.test(k)).map(([,v])=>String(v));
 return {type:s.type,id:s.id,version:s.version,...(s.type==="email"?{sender:String(d.sender??""),receivedAt:typeof d.received_at==="string"?d.received_at:undefined,direction:typeof d.direction==="string"?d.direction:undefined,language:detectEmailLanguage({subject:String(d.subject??""),text:String(d.text_body??"")})} : {}),title:String(d.title??d.subject??d.section??s.type).slice(0,200),body:relevantUpdatePassages(body,4000),truncated:Boolean(d.truncated)||body.length>4000,links};
}
