import type {ProposedWorkspaceMutation,WorkspaceContact} from "./types";
const key=(text:string)=>text.normalize("NFKC").trim().toLocaleLowerCase();
function names(contact:WorkspaceContact){return [contact.label,...Object.values(contact.localizedLabels??{}),contact.email,...(contact.identities??[]).map(identity=>identity.value)].filter((value):value is string=>typeof value==="string"&&!!value.trim());}
function mentioned(message:string,name:string){const text=key(message),needle=key(name);let start=text.indexOf(needle);while(start>=0){const before=text[start-1]??"",after=text[start+needle.length]??"";if(!(/[a-z0-9]/i.test(needle[0])&&/[a-z0-9]/i.test(before))&&!(/[a-z0-9]/i.test(needle.at(-1)!)&&/[a-z0-9]/i.test(after)))return true;start=text.indexOf(needle,start+1);}return false;}
export function personChatContext(message:string,contacts:readonly WorkspaceContact[]){
 let matches=contacts.filter(contact=>contact.entityType!=="organization"&&contact.status!=="archived"&&names(contact).some(name=>mentioned(message,name)));
 const exactEmails=matches.filter(c=>[c.email,...(c.identities??[]).filter(i=>i.type==="email").map(i=>i.value)].some(email=>email&&mentioned(message,email)));if(exactEmails.length===1)matches=exactEmails;
 const groups=new Map<string,WorkspaceContact[]>();for(const contact of matches)for(const name of names(contact).filter(name=>mentioned(message,name))){const group=groups.get(key(name))??[];if(!group.some(row=>row.id===contact.id))group.push(contact);groups.set(key(name),group);}
 return {matches:matches.slice(0,12).map(c=>({...c,notes:c.notes.slice(0,3000),relationshipSummary:c.relationshipSummary?.slice(0,1500)})),ambiguous:[...groups].filter(([,rows])=>rows.length>1).map(([name,rows])=>({name,ids:rows.map(row=>row.id)})),notice:"Saved person cards are owner-scoped context across all chats. Use exact card IDs and evidenced aliases. Ask which person for ambiguous names; never silently merge them. Only current-user facts may propose enrichment. Pending suggestions are not saved facts."};
}
const trimCard=(c:WorkspaceContact)=>({...c,notes:c.notes.slice(0,3000),relationshipSummary:c.relationshipSummary?.slice(0,1500)});
/**
 * Saved cards for a chat turn without the user asking: people named in the
 * current message (personChatContext), organizations named in it, and cards
 * named earlier in the conversation, so "him" or "that office" still has its card.
 */
export function relationshipChatContext(message:string,contacts:readonly WorkspaceContact[],earlier:readonly string[]=[]){
 const people=personChatContext(message,contacts);
 const live=contacts.filter(contact=>contact.status!=="archived");
 const named=(text:string,contact:WorkspaceContact)=>names(contact).some(name=>mentioned(text,name));
 const organizations=live.filter(contact=>contact.entityType==="organization"&&named(message,contact)).slice(0,6);
 const current=new Set([...people.matches,...organizations].map(contact=>contact.id));
 const history=earlier.join("\n");
 const earlierInConversation=history.trim()?live.filter(contact=>!current.has(contact.id)&&named(history,contact)).slice(0,6):[];
 return {...people,organizations:organizations.map(trimCard),earlierInConversation:earlierInConversation.map(trimCard)};
}
export function isPersonCardCommand(message:string,contacts:readonly WorkspaceContact[]){
 if(/\b(?:do not|don't|maybe|perhaps|should)\b|[>"“]|不要|別|别|しない/i.test(message))return false;
 if(/^(?:请|請|帮我|幫我|更新|修改|记住|記住|保存|追加|登録|変更)/.test(message)&&(/人物|联系人|聯絡人|連絡先|カード/.test(message)||personChatContext(message,contacts).matches.length===1))return true;
 return /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:create|add|save|update|edit|change|remember)\b/i.test(message.trim())&&(/\b(?:person|people|contact|relationship|card)\b/i.test(message)||(!/\b(?:calendar|event|meeting|schedule|project|note)\b/i.test(message)&&personChatContext(message,contacts).matches.length===1));
}
export function needsPersonEnrichment(message:string,contacts:readonly WorkspaceContact[]){
 if(/[?？]|\b(?:maybe|perhaps|fictional|example|not|never)\b/i.test(message))return false;
 return /\b(?:my|a) (?:friend|colleague|advisor|supervisor|collaborator) (?:called|named) /i.test(message)||(personChatContext(message,contacts).matches.length>0&&/\b(?:works? at|moved to|email (?:is|address)|phone (?:is|number)|is my|joined|left|no longer works)\b|就职|就職|朋友|友人|所属|メール|邮箱/.test(message));
}
/** Reuse known people and retain source evidence; incidental mentions do not authorize writes. */
export function preparePersonMutations(message:string,contacts:readonly WorkspaceContact[],mutations:ProposedWorkspaceMutation[],direct=false):ProposedWorkspaceMutation[]{
 const output:ProposedWorkspaceMutation[]=[];
 const ambiguousIds=new Set(personChatContext(message,contacts).ambiguous.flatMap(group=>group.ids));
 for(const mutation of mutations){
  if(mutation.kind!=="create_contact"&&mutation.kind!=="update_contact"){output.push(mutation);continue;}
  if(mutation.kind==="create_contact"&&mutation.contact.entityType==="organization"){output.push(mutation);continue;}
  if(direct&&mutation.kind==="update_contact"){if(!ambiguousIds.has(mutation.contactId)&&contacts.some(c=>c.id===mutation.contactId))output.push(mutation);continue;}
  const evidence=(mutation.evidence??[]).filter(quote=>quote.trim()&&message.includes(quote));if(!evidence.length&&!direct)continue;
  let existing=mutation.kind==="update_contact"?contacts.find(c=>c.id===mutation.contactId):undefined;
  if(mutation.kind==="create_contact"){
   const proposed=mutation.contact;
   const matches=contacts.filter(c=>c.entityType!=="organization"&&names(c).some(name=>[proposed.label,proposed.email,...Object.values(proposed.localizedLabels??{})].some(value=>value&&key(value)===key(name))));
   if(matches.length>1)continue;existing=matches[0];
   if(direct&&!existing){if(proposed.label&&mentioned(message,proposed.label))output.push(mutation);continue;}
   if(direct&&existing){const {notes,email,organization,relationshipToUser,phone,location}=proposed;output.push({id:mutation.id,kind:"update_contact",contactId:existing.id,patch:{...(email?{email}:{}),...(organization?{organization}:{}),...(relationshipToUser?{relationshipToUser}:{}),...(phone?{phone}:{}),...(location?{location}:{}),...(notes?{notes:[existing.notes,notes].filter(Boolean).join("\n\n")}: {})},evidence:mutation.evidence,reason:mutation.reason});continue;}
   if(!existing){if(!proposed.label||!evidence.some(quote=>mentioned(quote,proposed.label)))continue;output.push({...mutation,contact:{label:proposed.label,kind:"other",status:"active",entityType:"person",relationshipToUser:proposed.relationshipToUser&&evidence.some(q=>q.includes(proposed.relationshipToUser!))?proposed.relationshipToUser:undefined,email:proposed.email&&evidence.some(q=>q.includes(proposed.email!))?proposed.email:undefined,organization:proposed.organization&&evidence.some(q=>q.includes(proposed.organization!))?proposed.organization:undefined,notes:evidence.join("\n"),relationshipSummary:evidence.join("\n")},evidence});continue;}
  }
  if(!existing||ambiguousIds.has(existing.id)||!names(existing).some(name=>mentioned(message,name)))continue;
  const candidate=mutation.kind==="update_contact"?mutation.patch:mutation.contact;
  const patch:Extract<ProposedWorkspaceMutation,{kind:"update_contact"}>["patch"]={};
  for(const field of ["email","organization","relationshipToUser","phone","location"] as const){const value=candidate[field];if(typeof value==="string"&&value.trim()&&value!==existing[field]&&evidence.some(q=>key(q).includes(key(value))))patch[field]=value;}
  if(candidate.localizedLabels){const labels={...existing.localizedLabels};for(const [locale,name] of Object.entries(candidate.localizedLabels)){if(typeof name==="string"&&name.trim()&&labels[locale]!==name&&evidence.some(q=>q.includes(name)&&names(existing).some(old=>mentioned(q,old))))labels[locale]=name;}if(JSON.stringify(labels)!==JSON.stringify(existing.localizedLabels??{}))patch.localizedLabels=labels;}
  const note=candidate.notes??candidate.relationshipSummary;
  if(typeof note==="string"&&note.trim()&&!existing.notes.includes(note.trim())&&evidence.some(q=>q.includes(note.trim())))patch.notes=[existing.notes,note.trim()].filter(Boolean).join("\n\n");
  if(Object.keys(patch).length)output.push({id:mutation.id,kind:"update_contact",contactId:existing.id,patch,reason:mutation.reason,evidence});
 }
 // A literal introduction is enough to offer a card; no guessed identity or external search.
 if(!output.some(m=>m.kind==="create_contact"||m.kind==="update_contact")&&!/\b(?:not|never|don't|maybe|perhaps|fictional|example)\b|[>"“]/i.test(message)){
  const match=message.match(/\b(?:my|a) (friend|colleague|advisor|supervisor|collaborator) (?:called|named) ([\p{L}][\p{L}'’.-]*(?: [A-Z][\p{L}'’.-]*)?)/u);
  if(match&&!contacts.some(c=>names(c).some(name=>key(name)===key(match[2]))))output.push({id:"person-introduction",kind:"create_contact",contact:{label:match[2],kind:"other",status:"active",entityType:"person",relationshipToUser:match[1],notes:match[0],relationshipSummary:match[0]},reason:"Remember this relationship across chats",evidence:[match[0]]});
 }
 return output;
}
