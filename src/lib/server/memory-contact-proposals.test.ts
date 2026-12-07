import {describe,it,expect,vi} from "vitest";
vi.mock("./agent-invocation",()=>({runAgentWorkflow:vi.fn()}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:vi.fn()}));
vi.mock("./llm-admin-store",()=>({getLlmSnapshot:vi.fn()}));
import {attachAppliedMemoryContacts,recoverMemoryContacts,validateMemoryContacts} from "./memory-contact-proposals";
import type {ProposedWorkspaceMutation} from "@/lib/types";
const body="Matsuda-sensei (k@example.com, City University affiliation) approved serving as sub-advisor for fall 2026.";
const mutation:Extract<ProposedWorkspaceMutation,{kind:"create_contact"}>={id:"c",kind:"create_contact",reason:"Ongoing advisory relationship",evidence:[body],contact:{label:"Matsuda-sensei",email:"k@example.com",organization:"City University",relationshipSummary:body,entityType:"person",kind:"collaborator",status:"active",notes:body}};
describe("memory contact evidence",()=>{
 it("reports malformed language-name objects as validation errors rather than throwing in owner matching",()=>{
  const invalid=JSON.parse(JSON.stringify(mutation));invalid.contact.localizedLabels={ja:{name:"松田",evidence:body}};
  expect(()=>recoverMemoryContacts([invalid],body,[],{names:["Owner"],emails:[]})).toThrow("Invalid localized contact names");
  invalid.contact.localizedLabels={ja:"松田"};invalid.evidence=[{quote:body}];
  expect(()=>validateMemoryContacts([invalid],body)).toThrow("literal strings");
 });
 it("accepts a literal signature only through the verified sender address",()=>{
  const source={id:"mail",hash:"current",body:"林くん\n了解です。\n\n松田",senderEmail:"k@example.com",signature:"松田"};
  const bilingual={...mutation,evidence:[body,"松田"],contact:{...mutation.contact,localizedLabels:{ja:"松田"}}};
  expect(validateMemoryContacts([bilingual],body,[source])[0].localizedLabels).toEqual({ja:"松田"});
  expect(()=>validateMemoryContacts([bilingual],body,[{...source,senderEmail:"other@example.com"}])).toThrow();
  expect(()=>validateMemoryContacts([bilingual],body,[{...source,signature:"田中"}])).toThrow();
  expect(()=>validateMemoryContacts([{...bilingual,contact:{...bilingual.contact,email:undefined}}],body,[source])).toThrow();
 });
 it("uses only supplied verified source documents for a missing language name",()=>{
  const source="Matsuda-sensei (松田先生) uses k@example.com.";
  const bilingual={...mutation,evidence:[body,source],contact:{...mutation.contact,localizedLabels:{ja:"松田先生"}}};
  expect(validateMemoryContacts([bilingual],body,[{id:"email",hash:"verified",body:source}])[0].localizedLabels).toEqual({ja:"松田先生"});
  expect(()=>validateMemoryContacts([bilingual],body)).toThrow();
 });
 it("retains literal paired names and rejects guessed or unrelated names",()=>{
  const source="Matsuda-sensei (松田先生, k@example.com, City University) is my sub-advisor.";
  const contact={...mutation.contact,localizedLabels:{en:"Matsuda-sensei",ja:"松田先生"},relationshipSummary:source};
  expect(validateMemoryContacts([{...mutation,evidence:[source],contact}],source)[0].localizedLabels).toEqual(contact.localizedLabels);
  expect(()=>validateMemoryContacts([{...mutation,evidence:[source],contact:{...contact,localizedLabels:{ja:"松田太郎"}}}],source)).toThrow();
  const unrelated=source+" Tanaka's Japanese name is 田中.";
  expect(()=>validateMemoryContacts([{...mutation,evidence:[source,"Tanaka's Japanese name is 田中."],contact:{...contact,localizedLabels:{ja:"田中"}}}],unrelated)).toThrow();
 });
 it("retains evidenced identity, affiliation and relationship qualifications",()=>{expect(validateMemoryContacts([mutation],body)[0]).toMatchObject({label:"Matsuda-sensei",email:"k@example.com",organization:"City University",relationshipSummary:body});expect(validateMemoryContacts([],body)).toEqual([]);});
 it("rejects invented names, addresses, affiliations and relationship facts",()=>{for(const patch of [{label:"Tetsuya Matsuda"},{email:"other@example.com"},{organization:"Hollin"},{relationshipSummary:"Permanent professor"}])expect(()=>validateMemoryContacts([{...mutation,contact:{...mutation.contact,...patch}}],body)).toThrow();});
 it("rejects a verbatim one-off event as relationship context",()=>{
  const event="石田先生が契約変更後に開始する方針に同意";
  const m={...mutation,evidence:[event],contact:{...mutation.contact,label:"石田先生",email:undefined,organization:undefined,relationshipSummary:event,notes:event}};
  expect(()=>validateMemoryContacts([m],event)).toThrow(/lasting/);
 });
 it("repairs an event summary only with a lasting evidence quote",()=>{
  const lasting="Matsuda-sensei is my sub-advisor and prefers email in English.";const event="Matsuda-sensei agreed to meet next week.";const source=lasting+" "+event;
  const m={...mutation,evidence:[event,lasting],contact:{...mutation.contact,email:undefined,organization:undefined,relationshipSummary:event,notes:event}};
  expect(recoverMemoryContacts([m],source).contacts[0].relationshipSummary).toBe(lasting);
  expect(()=>recoverMemoryContacts([{...m,evidence:[event]}],source)).toThrow(/lasting/);
 });
 it("rejects paraphrased evidence and unrelated mutations",()=>{expect(()=>validateMemoryContacts([{...mutation,evidence:["He is an advisor"]}],body)).toThrow();expect(()=>validateMemoryContacts([{id:"t",kind:"create_task",task:{title:"Follow up",status:"open"}}],body)).toThrow();});
});

it("keeps View contact linked to the approved card after correcting its email",()=>{const links={memory:[{proposalId:"p",email:"old@example.com",contactId:undefined as string|undefined}]};attachAppliedMemoryContacts(links,[{proposal_batch_id:"p",object_id:"saved-card"}]);expect(links.memory[0].contactId).toBe("saved-card");});
it("does not guess between distinct contacts from one legacy packet",()=>{const links={memory:[{proposalId:"p",contactId:undefined as string|undefined}]};attachAppliedMemoryContacts(links,[{proposal_batch_id:"p",object_id:"one"},{proposal_batch_id:"p",object_id:"two"}]);expect(links.memory[0].contactId).toBeUndefined();});

describe("source-grounded automatic recovery",()=>{
 it("restores only original CRLF slices and still rejects changed words or spacing",()=>{
  const quote="Matsuda-sensei (松田先生)\nApproved the request.";
  const original="林さん\r\n\r\n"+quote.replaceAll("\n","\r\n")+"\r\n";
  const candidate={...mutation,evidence:[body,quote],contact:{...mutation.contact,localizedLabels:{ja:"松田先生"}}};
  const sources=[{id:"mail",hash:"verified",body:original}];const raw=JSON.stringify(candidate);
  expect(()=>validateMemoryContacts([candidate],body,sources)).toThrow();
  const result=recoverMemoryContacts([candidate],body,sources);
  expect(result.contacts[0].evidence[1]).toBe(quote.replaceAll("\n","\r\n"));expect(result.repairedFields).toBe(1);expect(JSON.stringify(candidate)).toBe(raw);
  expect(()=>recoverMemoryContacts([{...candidate,evidence:[body,quote.replace("Approved","Allowed")]}],body,sources)).toThrow();
  expect(()=>recoverMemoryContacts([{...candidate,evidence:[body,quote.replace("the request","the  request")]}],body,sources)).toThrow();
 });
 it("never combines separate affiliation excerpts",()=>{const source="Advisor is at City University. Advisor supports Hollin.";const m={...mutation,evidence:["Advisor is at City University.","Advisor supports Hollin."],contact:{...mutation.contact,label:"Advisor",email:undefined,organization:"City University. Advisor supports Hollin",relationshipSummary:source}};expect(()=>validateMemoryContacts([m],source)).toThrow();expect(recoverMemoryContacts([m],source).contacts[0].organization).toBeUndefined();});
 it("does not mutate the provider response or accept an invented address",()=>{const m={...mutation,contact:{...mutation.contact,organization:"City University, Hollin",relationshipSummary:"Invented professor"}};const raw=JSON.stringify(m);expect(recoverMemoryContacts([m],body).contacts[0]).toMatchObject({organization:undefined,relationshipSummary:body});expect(JSON.stringify(m)).toBe(raw);expect(()=>recoverMemoryContacts([{...m,contact:{...m.contact,email:"invented@example.com"}}],body)).toThrow();});
 it("never repairs altered source evidence, unrelated changes or a missing identity",()=>{expect(()=>recoverMemoryContacts([{...mutation,evidence:["Advisor approved all changes"]}],body)).toThrow();expect(()=>recoverMemoryContacts([{id:"t",kind:"create_task",task:{title:"Hidden",status:"open"}}],body)).toThrow();expect(()=>recoverMemoryContacts([{...mutation,contact:{...mutation.contact,label:"Unknown person"}}],body)).toThrow();});
});

it("retains only literally evidenced organization parent and role hints",()=>{
 const body="Advisor is a professor at GSPS. GSPS is a graduate school of Hollin.";
 const mutations=[{id:"m",kind:"create_contact",reason:"Advisory relationship",evidence:[body],contact:{label:"Advisor",organization:"GSPS",organizationParentName:"Hollin",organizationRole:"professor",relationshipSummary:body}}] as import("@/lib/types").ProposedWorkspaceMutation[];
 expect(validateMemoryContacts(mutations,body,[])[0]).toMatchObject({organizationParentName:"Hollin",organizationRole:"professor"});
 if(mutations[0].kind!=="create_contact")throw Error();
 mutations[0].contact.organizationParentName="Invented University";
 expect(()=>validateMemoryContacts(mutations,body,[])).toThrow("not evidenced");
});
