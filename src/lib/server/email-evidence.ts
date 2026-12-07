import { relevantUpdatePassages } from "@/lib/updates-policy";
import {createHash} from "node:crypto";
import {createSupabaseAdmin} from "./supabase-admin";
import type {EmailChatContext,Workspace} from "@/lib/types";
import {normalizeProactiveEvidence,proactiveText,emailTextNeedsAlternative,type ProactiveSource} from "@/lib/proactive-email-policy";
import {stripEmailHtml} from "@/lib/email-card-preview";
import {emailContextConnection,planEmailContextLookup} from "@/lib/email-context-policy";
import {redactSensitiveTokens} from "@/lib/secret-redaction";
type DB=ReturnType<typeof createSupabaseAdmin>;
export type EvidenceSource=ProactiveSource & {source_version:string;account_revision?:number|null;account_id?:string|null;account_key?:string;thread_key?:string;truncated?:boolean;score?:number};
export type EmailThreadState={accountKey:string;threadKey:string;incoming:{id:string;version:string;accountRevision:number|null}|null;outgoing:{id:string;version:string;accountRevision:number|null}|null};
export type EmailEvidencePacket={version?:2;threadStates?:EmailThreadState[];sources:EvidenceSource[];fingerprint:string;coverage:{candidateCount:number;messageCount:number;rounds:number;bounded:true;truncated:boolean;history:"all_saved";criticalSourceIds?:string[];contextComplete?:boolean}};
const STOP=new Set("about after again also another asking before been being can could doing email emails find from have hours? into just look mail need please prof professor relevant request should someone that their them there these they this told what when where which whom will with working would your you context span time series history inbox recent latest summarize summary draft send 確認 お願い 連絡 ご連絡 先生 こと ため 場合 よろしく ありがとう ござい すみません 恐れ入り 現在 今回 今後".split(" "));
/** Terms only select candidates; they never establish identity, obligations or agreement. */
export function evidenceTerms(text:string){
 const normalized=text.normalize("NFKC");
 const rawTokens=(normalized.match(/[\p{L}\p{N}@._+-]{2,100}/gu)??[]).filter(t=>!t.includes("@")&&!t.includes("."));
 // Split Japanese/mixed tokens on hiragana particles so compounds like "雇用申請" and "週所定時間" remain searchable.
 const tokens=rawTokens.flatMap(t=>/[\p{Script=Hiragana}]/u.test(t)?t.split(/[\p{Script=Hiragana}]+/u).filter(Boolean):[t]);
 const terms=tokens.map(t=>t.toLowerCase()).filter(t=>!STOP.has(t)&&(t.length>=3||t==="ra"||t==="ta"||(/[\p{Script=Han}\p{Script=Katakana}]/u.test(t)&&t.length>=2)));
 const hasJapanese=/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(normalized);
 if(/\bRA\b|research assistant|研究補助|勤務時間|working hours/i.test(normalized)) {
  if(hasJapanese) {
   terms.unshift("RA","勤務時間");
   terms.push("研究補助","research assistant");
  } else {
   terms.unshift("RA","research assistant","勤務時間","研究補助");
  }
 }
 return [...new Set(terms)].slice(0,8);
}
export function isEmailInvestigationRequest(text:string){return /\b(?:email|emails|mail|inbox)\b|メール|邮件|邮箱/i.test(text)&&/\b(?:find|search|investigate|context|related|relevant|contract|agreement|across|history)\b|探し|調べ|関連|契約|查找|相关|合同|历史/i.test(text);}
async function search(userId:string,terms:string[],ids:string[],threads:string[],automatic:boolean,db:DB,limit=100){
 const {data,error}=await db.rpc("om_updates_search_email_evidence",{p_user_id:userId,p_terms:terms,p_ids:ids.slice(0,30),p_threads:threads.slice(0,24),p_limit:limit,p_automatic:automatic,p_multi_account:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"});
 if(error)throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");return (data??[]) as unknown as EvidenceSource[];
}
function sourceScope(s:EvidenceSource){return (s.account_key??s.account_id??"legacy")+"\0"+(s.thread_key??s.gmail_thread_id??s.references_header?.[0]??s.in_reply_to??s.message_id??s.id);}
function rankSources(rows:EvidenceSource[],primaryId?:string,query=""){
 const terms=evidenceTerms(query).map(t=>t.toLowerCase());
 const score=(s:EvidenceSource)=>{
  const body=proactiveText(s).slice(0,4000).toLowerCase();
  const request=/please|could (?:you|we)|would (?:you|like)|can (?:you|we)|await|waiting|progress|adjust|contract|confirm|propos|お願い|調整|契約|進捗|連絡|ご確認|请|调整|合同|进展|确认/i.test(body)?5:0;
  return Math.min(s.score??0,8)+request+terms.filter(t=>body.includes(t)).length;
 };
 return [...rows].sort((a,b)=>Number(b.id===primaryId)-Number(a.id===primaryId)||score(b)-score(a)||b.received_at.localeCompare(a.received_at)||a.id.localeCompare(b.id));
}
export function boundEmailEvidence(rows:EvidenceSource[],primaryId?:string,rounds=2,options?:{threadStates:EmailThreadState[];pinnedIds:string[];query?:string;contextComplete?:boolean}):EmailEvidencePacket{
 const unique=[...new Map(rows.map(r=>[r.id,r])).values()];
 const ranked=rankSources(unique,primaryId,options?.query);
 const pinned=new Set([...(options?.pinnedIds??[]),...(primaryId?[primaryId]:[])]);
 const diverse:EvidenceSource[]=[];const seen=new Set<string>();
 for(const r of ranked){const key=sourceScope(r);if(!seen.has(key)){seen.add(key);diverse.push(r);}}
 const order=options?[...ranked.filter(r=>pinned.has(r.id)),...ranked.filter(r=>!pinned.has(r.id))]:[...diverse,...ranked.filter(r=>!diverse.some(d=>d.id===r.id))];
 const selected=order.slice(0,24).map(r=>({...r,subject:redactSensitiveTokens(r.subject).slice(0,300),sender:r.sender.slice(0,200),recipients:r.recipients?.slice(0,20).map(v=>v.slice(0,200)),cc:r.cc?.slice(0,20).map(v=>v.slice(0,200)),text_body:redactSensitiveTokens(relevantUpdatePassages(normalizeProactiveEvidence(proactiveText({...r,text_body:stripEmailHtml(r.text_body)})),5000,options?.query)),html_body:null}));
 const coverage:EmailEvidencePacket["coverage"]={candidateCount:rows.length,messageCount:selected.length,rounds,bounded:true,truncated:unique.length>selected.length||selected.some(r=>r.truncated||r.text_body.length>=5000),history:"all_saved",...(options?{criticalSourceIds:selected.filter(s=>pinned.has(s.id)).map(s=>s.id),contextComplete:options.contextComplete!==false}: {})};
 const make=()=>({...(options?{version:2 as const,threadStates:options.threadStates}:{}),sources:selected,fingerprint:"x".repeat(64),coverage});
 // PostgreSQL checks jsonb::text, which adds separator whitespace. Indented
 // JSON conservatively includes that overhead before removing optional history.
 while(Buffer.byteLength(JSON.stringify(make(),null,1),"utf8")>49152){
  const optional=selected.findLastIndex(s=>!pinned.has(s.id));
  if(optional>=0){selected.splice(optional,1);coverage.truncated=true;continue;}
  const longest=[...selected].sort((a,b)=>b.text_body.length-a.text_body.length)[0];
  if(longest?.text_body.length>256){const limit=Math.max(256,Math.floor(longest.text_body.length*.7));longest.text_body=limit<600?longest.text_body.slice(0,limit):relevantUpdatePassages(longest.text_body,limit,options?.query);longest.truncated=true;coverage.truncated=true;continue;}
  if(options && options.threadStates.length>1){
   const primary=selected.find(s=>s.id===primaryId)??selected[0];const scope=sourceScope(primary);
   const states=options.threadStates.filter(s=>s.accountKey+"\0"+s.threadKey===scope);
   return boundEmailEvidence(unique.filter(s=>sourceScope(s)===scope),primaryId,rounds,{...options,threadStates:states,contextComplete:false});
  }
  if(selected.length>1&&!options){selected.pop();coverage.truncated=true;continue;}
  throw new Error("EMAIL_EVIDENCE_TOO_LARGE");
 }
 coverage.messageCount=selected.length;
 const fingerprint=createHash("sha256").update(JSON.stringify({purpose:options?"updates-linked-context-v2":"email-evidence-v1",states:options?.threadStates.slice().sort((a,b)=>(a.accountKey+a.threadKey).localeCompare(b.accountKey+b.threadKey)),sources:[...selected].sort((a,b)=>a.id.localeCompare(b.id)).map(r=>[r.id,r.source_version,r.account_revision??null,r.text_body])})).digest("hex");
 return {...make(),fingerprint};
}
/** An outgoing message elsewhere in the mailbox cannot change this thread's recommendation. */
export function latestOwnedThreadSend(packet: EmailEvidencePacket | undefined, triggerId: string) {
 const trigger = packet?.sources.find(source => source.id === triggerId);
 if (!trigger?.thread_key) return undefined;
 return packet?.sources.filter(source => source.direction === "outgoing" && sourceScope(source) === sourceScope(trigger))
  .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
}

export const calendarReviewThreadLimit = 10;
type EvidenceInput={query:string;seedIds?:string[];automatic?:boolean;workspace?:Workspace;calendarReview?:true};
type ThreadSnapshot={states:EmailThreadState[];sources:EvidenceSource[]};
async function automaticThreadSnapshot(userId:string,ids:string[],db:DB):Promise<ThreadSnapshot>{
 const {data,error}=await db.rpc("om_updates_email_thread_state",{p_user:userId,p_ids:ids,p_automatic:true,p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"});
 const snapshot=data as unknown as ThreadSnapshot|null;
 if(error || !snapshot || !Array.isArray(snapshot.states) || !Array.isArray(snapshot.sources))throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");
 return snapshot;
}
async function hydrateAutomaticSources(userId:string,sources:EvidenceSource[],db:DB){
 const sparse=sources.filter(source=>emailTextNeedsAlternative(source.text_body));
 if(!sparse.length)return sources;
 const {data,error}=await db.from("email_messages").select("id,text_body,html_body").eq("user_id",userId).in("id",sparse.map(source=>source.id));
 if(error || !data || sparse.some(source=>!data.some(row=>row.id===source.id)))throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");
 return sources.map(source=>{const row=data.find(row=>row.id===source.id);return row?{...source,text_body:row.text_body??"",html_body:row.html_body,truncated:false}:source;});
}
const referenceSource=(source:EvidenceSource)=>({id:source.id,text:source.subject+"\n"+proactiveText(source),currentText:proactiveText(source)});
function excerptAutomaticSource(source:EvidenceSource,limit:number,query:string):EvidenceSource{
 const body=proactiveText(source);
 return {...source,text_body:relevantUpdatePassages(body,limit,query),html_body:null,truncated:Boolean(source.truncated)||body.length>limit};
}
/** Automatic processing starts with eligible, account-scoped actual threads.
 * Broad user-requested investigations keep their separate retrieval behavior. */
async function retrieveAutomaticEmailEvidence(userId:string,input:EvidenceInput,db:DB):Promise<EmailEvidencePacket>{
 const seedLimit=4;
 const ids=[...new Set(input.seedIds??[])].slice(0,seedLimit),primaryId=ids[0];
 const threadLimit=input.calendarReview?calendarReviewThreadLimit:6;
 const empty=()=>boundEmailEvidence([],primaryId,0,{threadStates:[],pinnedIds:[],contextComplete:false});
 if(!primaryId)return empty();
 const snapshot=await automaticThreadSnapshot(userId,ids,db);
 const seeds=snapshot.sources.filter(source=>ids.includes(source.id));
 if(!seeds.some(source=>source.id===primaryId))return empty();
 const scopes=new Set(seeds.map(sourceScope));
 const states=snapshot.states.filter(state=>scopes.has(state.accountKey+"\0"+state.threadKey));
 if(!states.length)throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");
 const {data,error}=await db.rpc("om_updates_email_rows",{p_user:userId,p_automatic:true,p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true",p_ids:[],p_threads:states.map(({accountKey,threadKey})=>({accountKey,threadKey}))})
  .order("received_at",{ascending:false}).limit(threadLimit+(input.calendarReview?1:0));
 if(error)throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");
 const history=((data??[]) as Array<{body:EvidenceSource}>).map(row=>row.body).filter(source=>source && scopes.has(sourceScope(source)));
 const required=new Set([...ids,...states.flatMap(state=>[state.incoming?.id,state.outgoing?.id].filter((id):id is string=>Boolean(id)))]);
 const threadRows=[...new Map([...history,...snapshot.sources.filter(source=>scopes.has(sourceScope(source)))].map(source=>[source.id,source])).values()]
  .sort((a,b)=>Number(b.id===primaryId)-Number(a.id===primaryId)||Number(required.has(b.id))-Number(required.has(a.id))||b.received_at.localeCompare(a.received_at)||a.id.localeCompare(b.id));
 const thread=await hydrateAutomaticSources(userId,threadRows.slice(0,threadLimit),db);
 const primary=thread.find(source=>source.id===primaryId)!;
 const linkedIds=(input.workspace?.plans??[]).filter(plan=>["active","planned"].includes(plan.status) && plan.sourceRefs?.some(ref=>ref.emailMessageId===primaryId))
  .flatMap(plan=>plan.sourceRefs?.flatMap(ref=>ref.emailMessageId?[ref.emailMessageId]:[])??[]);
 // Multiple explicit seeds are supplied by an owning workflow (for example a
 // calendar occurrence comparison); do not discover additional conversations.
 const lookup=ids.length===1?planEmailContextLookup(referenceSource(primary),thread.map(referenceSource),linkedIds):undefined;
 let extras:EvidenceSource[]=[],extraStates:EmailThreadState[]=[],searched=0,candidateCount=threadRows.length,relatedComplete=!lookup;
 if(lookup){
  searched=1;
  try {
  const candidates=await search(userId,lookup.references.map(reference=>reference.value),lookup.linkedIds,[],true,db,12);
  candidateCount+=candidates.length;
  const candidate=rankSources(candidates.filter(source=>!scopes.has(sourceScope(source)) && emailContextConnection(lookup,referenceSource(source))),undefined,input.query)[0];
  if(candidate){
   const related=await automaticThreadSnapshot(userId,[candidate.id],db);
   const hydrated=await hydrateAutomaticSources(userId,related.sources,db);
   const fresh=hydrated.find(source=>source.id===candidate.id);
   // Recheck the exact connection after the canonical snapshot: a search hit
   // may have changed, lost consent or moved threads since candidate selection.
   if(fresh && !scopes.has(sourceScope(fresh)) && emailContextConnection(lookup,referenceSource(fresh)) && related.states.some(state=>state.accountKey+"\0"+state.threadKey===sourceScope(fresh))){
    const scope=sourceScope(fresh);
    extras=hydrated.filter(source=>sourceScope(source)===scope).slice(0,3).map(source=>excerptAutomaticSource(source,1200,lookup.references.map(reference=>reference.value).join(" ")));
    extraStates=related.states.filter(state=>state.accountKey+"\0"+state.threadKey===scope);
    relatedComplete=true;
   }
  }
  } catch {
   // Optional lookup failure leaves only the verified actual thread.
   extras=[];extraStates=[];relatedComplete=false;
  }
 }
 const selected=[...thread.map(source=>excerptAutomaticSource(source,source.id===primaryId?4000:2000,input.query)),...extras];
 const packet=boundEmailEvidence(selected,primaryId,searched,{threadStates:[...states,...extraStates],pinnedIds:selected.map(source=>source.id),query:input.query,
  contextComplete:relatedComplete && [...required].every(id=>thread.some(source=>source.id===id)) && (input.seedIds?.length??0)<=seedLimit});
 packet.coverage.candidateCount=candidateCount;
 packet.coverage.truncated ||= threadRows.length>thread.length || (!input.calendarReview&&(data?.length??0)===threadLimit);
 return packet;
}
export async function retrieveEmailEvidence(userId:string,input:EvidenceInput,db:DB=createSupabaseAdmin()):Promise<EmailEvidencePacket>{
 if(input.automatic)return retrieveAutomaticEmailEvidence(userId,input,db);
 const terms=evidenceTerms(input.query);
 const first=await search(userId,terms,input.seedIds??[],[],Boolean(input.automatic),db);
 const text=first.slice(0,12).map(s=>`${s.sender} ${s.subject} ${s.text_body.slice(0,2500)}`).join("\n");
 const matchedContacts=(input.workspace?.contacts??[]).filter(c=>c.entityType!=="organization"&&c.status!=="archived"&&first.some(s=>[s.sender,...(s.recipients??[]),...(s.cc??[])].some(v=>(v.toLowerCase().match(/[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9.-]+/g)??[]).some(email=>[c.email,...(c.identities??[]).filter(i=>i.type==="email"&&i.verified).map(i=>i.value)].some(identity=>identity?.toLowerCase()===email)))));
 const aliases=matchedContacts.flatMap(c=>[c.label,...Object.values(c.localizedLabels??{})]).flatMap(evidenceTerms);
 const linked=(input.workspace?.plans??[]).filter(p=>p.sourceRefs?.some(ref=>first.some(s=>s.id===ref.emailMessageId))).flatMap(p=>p.sourceRefs?.flatMap(ref=>ref.emailMessageId?[ref.emailMessageId]:[])??[]);
 const second=await search(userId,[...new Set([...terms.slice(0,4),...aliases,...evidenceTerms(text)])].slice(0,8),[...(input.seedIds??[]),...linked],first.map(s=>s.gmail_thread_id).filter((t):t is string=>Boolean(t)),Boolean(input.automatic),db);
 const rows=[...new Map([...first,...second].map(s=>[s.id,s])).values()];
 const ranked=rankSources(rows,input.seedIds?.[0],input.query);
 const representatives:EvidenceSource[]=[];const seen=new Set<string>();
 for(const row of ranked){const key=sourceScope(row);if(!seen.has(key)){seen.add(key);representatives.push(row);if(representatives.length===4)break;}}
 const {data,error}=await db.rpc("om_updates_email_thread_state",{p_user:userId,p_ids:representatives.map(s=>s.id),p_automatic:Boolean(input.automatic),p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"});
 const snapshot=data as unknown as {states?:EmailThreadState[];sources?:EvidenceSource[]}|null;
 if(error || !snapshot || !Array.isArray(snapshot.states) || !Array.isArray(snapshot.sources))throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");
 if(!snapshot.states.length)return boundEmailEvidence([],input.seedIds?.[0]);
 const allowed=new Set(snapshot.states.map(s=>s.accountKey+"\0"+s.threadKey));
 const selectedRows=rows.filter(row=>allowed.has(sourceScope(row)));
 const combined=[...new Map([...selectedRows,...snapshot.sources].map(row=>[row.id,row])).values()];
 const pinned=[...new Set([...representatives.map(r=>r.id),...snapshot.sources.map(r=>r.id)])];
 const options={threadStates:snapshot.states,pinnedIds:pinned,query:input.query};
 const bounded=boundEmailEvidence(combined,input.seedIds?.[0],2,options);
 const selected=new Set(bounded.sources.map(source=>source.id));
 const sparse=combined.filter(source=>selected.has(source.id)&&emailTextNeedsAlternative(source.text_body));
 if(!sparse.length)return bounded;
 // The canonical RPC establishes eligibility and the full-source version first.
 // Its text projection may itself be a MIME preview or truncated raw HTML.
 const {data:parts,error:partsError}=await db.from("email_messages").select("id,text_body,html_body").eq("user_id",userId).in("id",sparse.map(source=>source.id));
 if(partsError||!parts||sparse.some(source=>!parts.some(part=>part.id===source.id)))throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");
 const hydrated=combined.map(source=>{const part=parts.find(part=>part.id===source.id);return part?{...source,text_body:part.text_body??"",html_body:part.html_body,truncated:false}:source;});
 return boundEmailEvidence(hydrated,input.seedIds?.[0],2,options);
}

/** Incomplete related context still permits exact evidence within the trigger conversation. */
export function emailEvidenceAllowsClaims(packet:EmailEvidencePacket|undefined,messageIds:string[]){
 if(packet?.coverage.contextComplete!==false)return true;
 const primary=packet.sources[0];
 return Boolean(primary)&&messageIds.every(id=>packet.sources.some(s=>s.id===id&&sourceScope(s)===sourceScope(primary)));
}
export type EmailEvidenceRevision = Pick<EmailEvidencePacket, "version" | "threadStates"> & {
 sources: Array<Pick<EvidenceSource, "id" | "source_version" | "account_revision" | "received_at" | "direction">>;
};
export async function evidencePacketCurrent(userId:string,packet:EmailEvidenceRevision,automatic:boolean,db:DB=createSupabaseAdmin()){
 const {data,error}=await db.rpc("om_updates_email_evidence_current",{p_user:userId,p_packet:packet,p_automatic:automatic,p_multi:process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true"});
 if(error)throw new Error("EMAIL_EVIDENCE_UNAVAILABLE");return data===true;
}
export function evidenceChatContext(packet:EmailEvidencePacket):EmailChatContext{
 return {requested:true,status:packet.sources.length?"ready":"empty",windowLabel:"Relevant saved email history (bounded retrieval; not an exhaustive mailbox review)",syncStatus:"stored",messageCount:packet.sources.length,evidenceCoverage:packet.coverage,messages:packet.sources.map(s=>({messageId:s.id,sender:s.sender,subject:s.subject,receivedAt:s.received_at,direction:s.direction,sourceVersion:s.source_version,categoryNames:[],triageSummary:undefined,bodyExcerpt:s.text_body,bodyTruncated:Boolean(s.truncated)||packet.coverage.truncated}))};
}
