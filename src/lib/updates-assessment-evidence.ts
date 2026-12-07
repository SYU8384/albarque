import {normalizeProactiveEvidence,proactiveText,type ProactiveSource} from "./proactive-email-policy";

export type SourceExcerpt={quoteId:string;text:string};
/** Excerpt text comes from the current bounded source; never from model prose. */
export function sourceExcerpts(source:ProactiveSource):SourceExcerpt[]{
 let remaining=normalizeProactiveEvidence(`${source.subject??""}\n${proactiveText({...source,text_body:source.text_body??""})}`);
 const excerpts:SourceExcerpt[]=[];
 while(remaining.length){
  let end=Math.min(320,remaining.length);
  if(end<remaining.length){const space=remaining.lastIndexOf(" ",end);if(space>=160)end=space;}
  if(remaining.slice(end).trim().length<8)end=remaining.length;
  const text=remaining.slice(0,end).trim();remaining=remaining.slice(end).trim();
  if(text.length>=8)excerpts.push({quoteId:`q${excerpts.length}`,text});
 }
 return excerpts;
}
export function promptSourcesWithExcerpts(sources:ProactiveSource[]){
 return sources.map(source=>{const {text_body:_body,html_body:_html,...metadata}=source;return {...metadata,excerpts:sourceExcerpts(source)};});
}
function object(value:unknown):value is Record<string,unknown>{return Boolean(value)&&typeof value==="object"&&!Array.isArray(value);}

/** Resolve only known source-local IDs, then run the unchanged evidence validator. */
export function resolveAssessmentExcerpts(reply:string,sources:ProactiveSource[]):string|undefined{
 try{
  const value:unknown=JSON.parse(reply);if(!object(value))return;
  const resolve=(refs:unknown):unknown=>{
   if(!Array.isArray(refs))return refs;
   return refs.map(ref=>{
    if(!object(ref)||ref.quoteId===undefined)return ref;
    const source=sources.find(s=>s.id===ref.messageId);
    const excerpt=source&&sourceExcerpts(source).find(e=>e.quoteId===ref.quoteId);
    if(!excerpt||(ref.quote!==undefined&&(typeof ref.quote!=="string"||normalizeProactiveEvidence(ref.quote)!==excerpt.text)))throw new Error("Unknown or conflicting excerpt");
    return {messageId:source!.id,quote:excerpt.text};
   });
  };
  if(value.evidence!==undefined)value.evidence=resolve(value.evidence);
  if(Array.isArray(value.confirmedFacts))value.confirmedFacts=value.confirmedFacts.map(f=>object(f)?{...f,evidence:resolve(f.evidence)}:f);
  return JSON.stringify(value);
 }catch{return;}
}
