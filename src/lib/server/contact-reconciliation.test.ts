vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import {describe,it,expect,vi} from "vitest";
import {decideContactReconciliation,assessContactSnapshot,answerContactProposal,processContactReconciliation,type ContactSnapshot} from "./contact-reconciliation";
import {contactIdentityKey} from "@/lib/contact-reconciliation";
const mocks=vi.hoisted(()=>({run:vi.fn()}));vi.mock("./agent-invocation",()=>({runAgentWorkflow:mocks.run}));
const saved={id:"emi",label:"Emi Kurata",email:"emi@example.org",notes:"Joint Tuesday seminar with Prof. Prescott.",relationship_summary:"Joint Tuesday seminar with Prof. Prescott.",organization:"Hollin",entity_type:"person",identities:[],updated_at:"2026-10-15"};
function snapshot():ContactSnapshot{return {mutation:{id:"m",kind:"create_contact",contact:{status:"active",kind:"collaborator",notes:"",label:"Prof. Emi Kurata",email:"emi@example.org",relationshipSummary:"Emi Kurata cohosts the Tuesday seminar with Prof. Prescott.",organization:"Hollin"},evidence:["Emi Kurata cohosts the Tuesday seminar with Prof. Prescott."]},mutationId:"m",proposalId:"p",proposalUpdatedAt:"2026-10-15",fingerprint:"f",sourceVerified:true,userEdited:[],sources:[{kind:"email",id:"e",body:"Emi Kurata cohosts the Tuesday seminar with Prof. Prescott.",verified:true}],contacts:[{...saved}],decisions:[]};}
const assessment={identity:"same" as const,targetContactId:"emi",additive:true,highConfidence:true,reason:"Same saved address; supported compatible seminar context."};
describe("person reconciliation at the persistence boundary",()=>{
 it("requires approval for a sourced new language name even with exact identity",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
  s.mutation.contact.localizedLabels={ja:"栗田恵美"};
  const result=decideContactReconciliation(s,assessment);
  expect(result.action).toBe("review");expect(result.patch["localizedLabels.ja"]).toBe("栗田恵美");
 });
 it("routes a spaced Han alias to identity review instead of creating a person",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
  s.mutation.contact.label="何若";
  s.mutation.contact.email="new@example.org";
  s.contacts[0]={...saved,label:"Prof. HALE Ruo",email:null,localized_labels:{ja:"何 若"}};
  const result=decideContactReconciliation(s);
  expect(result.reconciliation.classification).toBe("clarification");
  expect(result.reconciliation.candidateContactIds).toEqual(["emi"]);
 });
 it("proposes a sourced first email once the spaced alias is confirmed",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
  s.mutation.contact={...s.mutation.contact,label:"何若",email:"hale@example.org",organization:undefined,relationshipSummary:undefined};
  s.contacts[0]={...saved,label:"Prof. HALE Ruo",email:null,localized_labels:{ja:"何 若"}};
  s.sources[0].body="何若 <hale@example.org>";
  s.decisions=[{identity_key:contactIdentityKey(s.mutation.contact),contact_id:"emi",decision:"same"}];
  const result=decideContactReconciliation(s);
  expect(result.reconciliation.classification).toBe("existing_update");
  expect(result.patch).toEqual({email:"hale@example.org"});
 });
 it("finds saved Japanese names without treating them as verified identities",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
  delete s.mutation.contact.email;s.mutation.contact.label="栗田恵美";s.contacts[0].localized_labels={ja:"栗田恵美"};
  const result=decideContactReconciliation(s);
  expect(result.reconciliation.classification).toBe("clarification");expect(result.reconciliation.candidateContactIds).toEqual(["emi"]);
 });
 it("keeps conflicting language spellings explicit and validates answer changes",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();s.contacts[0].localized_labels={ja:"旧表記"};s.mutation.contact.localizedLabels={ja:"栗田恵美"};
  expect(decideContactReconciliation(s,assessment).reconciliation.conflicts).toContainEqual({field:"localizedLabels.ja",existingValue:"旧表記",incomingValue:"栗田恵美"});
  const answer="Same person; add the Japanese name.";
  expect(decideContactReconciliation(s,{...assessment,answerQuote:answer,changes:{"localizedLabels.ja":"栗田恵美"}},answer).patch["localizedLabels.ja"]).toBe("栗田恵美");
  expect(()=>decideContactReconciliation(s,{...assessment,answerQuote:answer,changes:{"localizedLabels.ja":"架空"}},answer)).toThrow("UNSUPPORTED");
 });
 it("adds supported context without replacing original notes",()=>{const r=decideContactReconciliation(snapshot(),assessment);expect(r.action).toBe("apply");expect(r.patch.notes).toBe(saved.notes+"\n\nEmi Kurata cohosts the Tuesday seminar with Prof. Prescott.");expect(r.patch).not.toHaveProperty("relationshipSummary");});
 it("does not trust a model confidence score without identity evidence",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")delete s.mutation.contact.email;expect(decideContactReconciliation(s,assessment).reconciliation.classification).toBe("clarification");});
 it("recognizes a unique title variant with specific corroboration",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")delete s.mutation.contact.email;expect(decideContactReconciliation(s,{...assessment,sourceQuote:s.sources[0].body,existingQuote:saved.notes}).action).toBe("apply");});
 it("records an explicit different-person decision without a model for an ambiguous name match", async () => {
  const s = snapshot();
  if (s.mutation.kind !== "create_contact") throw Error();
  s.mutation.contact.email = "different@example.org";
  mocks.run.mockClear();
  const result = await assessContactSnapshot("user", s, "Different person");
  expect(result).toMatchObject({
   action: "different", patch: {}, reconciliation: {classification: "new_person", candidateContactIds: ["emi"]},
  });
  expect(mocks.run).not.toHaveBeenCalled();
 });
 it("asks about two people sharing the same name",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")delete s.mutation.contact.email;s.contacts.push({...saved,id:"other"});expect(decideContactReconciliation(s,{...assessment,sourceQuote:s.sources[0].body,existingQuote:saved.notes}).action).toBe("review");});
 it("matches saved alternate addresses",()=>{const s=snapshot();s.contacts[0]={...saved,email:"primary@example.org",identities:[{type:"email",value:"emi@example.org"}]};expect(decideContactReconciliation(s,assessment).action).toBe("apply");});
 it("asks before adding an alternate email based on name/context",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")s.mutation.contact.email="new@example.org";const r=decideContactReconciliation(s,{...assessment,sourceQuote:s.sources[0].body,existingQuote:saved.notes});expect(r.reconciliation.conflicts).toEqual([]);expect(r.patch.email).toBe("new@example.org");expect(r.action).toBe("review");});
 it("withholds conflicting affiliations",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")s.mutation.contact.organization="Another university";expect(decideContactReconciliation(s,assessment).reconciliation.classification).toBe("clarification");});
 it("withholds semantic conflicts despite exact identity",()=>{expect(decideContactReconciliation(snapshot(),{...assessment,additive:false,conflicts:[{field:"notes",existingValue:"Tuesday",incomingValue:"Wednesday"}]}).action).toBe("review");});
 it("does not automatically trust unsupported memory extraction",()=>{const s=snapshot();s.sourceVerified=false;expect(decideContactReconciliation(s,assessment).action).toBe("review");});
 it("preserves user-edited proposals",()=>{const s=snapshot();s.userEdited=["contact.notes"];expect(decideContactReconciliation(s,assessment).action).toBe("review");});
 it("suppresses already recorded facts",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")s.mutation.contact.relationshipSummary=saved.notes;expect(decideContactReconciliation(s).action).toBe("known");});
 it("leaves unmatched new people for explicit creation",()=>{const s=snapshot();s.contacts=[];expect(decideContactReconciliation(s).reconciliation.classification).toBe("new_person");});
 it("remembers a same-person decision",()=>{const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;s.decisions=[{identity_key:contactIdentityKey(s.mutation.contact),contact_id:"emi",decision:"same"}];expect(decideContactReconciliation(s,assessment).action).toBe("apply");});
 it("does not confuse an explicit different-person decision with name matching",()=>{const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;s.decisions=[{identity_key:contactIdentityKey(s.mutation.contact),contact_id:"emi",decision:"different"}];expect(decideContactReconciliation(s,assessment).reconciliation.classification).toBe("new_person");});
 it("applies the clear answer's explicitly authorized addition",()=>{const s=snapshot();const answer="Same Emi, add the seminar detail.";expect(decideContactReconciliation(s,{...assessment,answerQuote:answer,changes:{notes:"Emi Kurata cohosts the Tuesday seminar with Prof. Prescott."}},answer).action).toBe("apply");});
 it("does not let a bare identity answer settle a factual conflict",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")s.mutation.contact.organization="Another university";const answer="Same Emi";expect(decideContactReconciliation(s,{...assessment,answerQuote:answer,changes:{}},answer).action).toBe("review");});
 it("rejects model-invented answer values",()=>{expect(()=>decideContactReconciliation(snapshot(),{...assessment,answerQuote:"same",changes:{organization:"Invented"}},"same")).toThrow("UNSUPPORTED");});
 it("returns a follow-up for an ambiguous answer",()=>{const s=snapshot();if(s.mutation.kind==="create_contact")delete s.mutation.contact.email;const r=decideContactReconciliation(s,{...assessment,identity:"uncertain",highConfidence:false,question:"Which Emi?"},"not sure");expect(r.reconciliation.question).toBe("Which Emi?");expect(r.action).toBe("review");});
 it("uses one tools-disabled OpenClaw assessment and fails closed",async()=>{mocks.run.mockResolvedValue({error:"LLM_BLOCKED: unreachable"});const r=await assessContactSnapshot("user",snapshot());expect(r.action).toBe("review");expect(mocks.run).toHaveBeenCalledWith("user",expect.anything(),expect.objectContaining({disableTools:true,maxInferenceAttempts:1}));});
});
describe("contact answers and leased worker",()=>{
 function dbFor(s:ContactSnapshot,prior:unknown=null){const q:{[key:string]:any}={};for(const k of ["select","eq","update"])q[k]=vi.fn(()=>q);q.maybeSingle=vi.fn(async()=>({data:prior,error:null}));const rpc=vi.fn(async(name:string):Promise<{data:unknown;error:null}>=>name==="om_contact_reconciliation_snapshot"?{data:s,error:null}:{data:{status:"applied"},error:null});return {from:vi.fn(()=>q),rpc,q};}
 const input={mutationId:"m",answer:"Same Emi; add the seminar detail.",expectedUpdatedAt:"2026-10-15",idempotencyKey:"00000000-0000-4000-8000-000000000010"};
 it("applies a clear answer directly with the owner and expected version",async()=>{const s=snapshot(),db=dbFor(s);mocks.run.mockResolvedValue({reply:JSON.stringify({...assessment,answerQuote:input.answer,changes:{notes:"Emi Kurata cohosts the Tuesday seminar with Prof. Prescott."}})});await answerContactProposal("owner","p",input,db as never);expect(db.rpc).toHaveBeenLastCalledWith("om_commit_contact_reconciliation",expect.objectContaining({p_user_id:"owner",p_answer:input.answer,p_expected:input.expectedUpdatedAt,p_answer_key:input.idempotencyKey,p_fingerprint:s.fingerprint,p_result:expect.objectContaining({action:"apply"})}));});
 it("returns a durable idempotent receipt without a second model call",async()=>{mocks.run.mockClear();const receipt={status:"applied"};const db=dbFor(snapshot(),{answer:input.answer,mutation_id:"m",proposal_id:"p",result:receipt});expect(await answerContactProposal("owner","p",input,db as never)).toEqual(receipt);expect(mocks.run).not.toHaveBeenCalled();expect(db.rpc).not.toHaveBeenCalled();});
 it("rejects a stale proposal before inference",async()=>{mocks.run.mockClear();const db=dbFor({...snapshot(),proposalUpdatedAt:"2026-10-16"});await expect(answerContactProposal("owner","p",input,db as never)).rejects.toThrow("STALE");expect(mocks.run).not.toHaveBeenCalled();});
 it("does not resolve a different owner's proposal",async()=>{const db=dbFor({...snapshot(),proposalId:"another"});await expect(answerContactProposal("owner","p",input,db as never)).rejects.toThrow("STALE");expect(db.rpc).toHaveBeenCalledWith("om_contact_reconciliation_snapshot",{p_user_id:"owner",p_mutation_id:"m"});});
 it("commits worker results under the claimed lease",async()=>{const s=snapshot();s.contacts=[];const db=dbFor(s);db.rpc.mockImplementation(async(name:string)=>name==="om_claim_contact_reconciliation"?{data:[{user_id:"owner",mutation_id:"m",lease_token:"lease"}],error:null}:name==="om_contact_reconciliation_snapshot"?{data:s,error:null}:{data:{status:"question"},error:null});await processContactReconciliation(1,db as never);expect(db.rpc).toHaveBeenCalledWith("om_commit_contact_reconciliation",expect.objectContaining({p_user_id:"owner",p_token:"lease",p_fingerprint:s.fingerprint}));});
});
it("accepts only assessment data and rejects model-proposed writes", async () => {
 mocks.run.mockResolvedValue({reply:JSON.stringify(assessment),citations:[],proposedMutations:[]});
 expect((await assessContactSnapshot("owner",snapshot())).action).toBe("apply");
 const validate=mocks.run.mock.lastCall![2].validateResponse;
 expect(validate({reply:JSON.stringify(assessment),citations:[],proposedMutations:[]})).toBe(true);
 expect(validate({reply:JSON.stringify(assessment),proposedMutations:[{contactId:"emi",op:"append-notes"}]})).toBe(false);
 expect(validate({reply:JSON.stringify({assessment}),proposedMutations:[]})).toBe(false);
});
it("shows one affiliation conflict when deterministic and semantic checks agree", () => {
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();s.mutation.contact.organization="Birch Institute";
 const r=decideContactReconciliation(s,{...assessment,additive:false,conflicts:[{field:"organization",existingValue:"Hollin",incomingValue:"Birch Institute"}]});
 expect(r.action).toBe("review");expect(r.reconciliation.conflicts).toHaveLength(1);
});
it("asks a focused identity question when the model leaves its question blank", () => {
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;
 const r=decideContactReconciliation(s,{...assessment,question:""});
 expect(r.action).toBe("review");expect(r.reconciliation.question).toContain("same person");
});

describe("owner identity clarification regressions",()=>{
 it("applies supported additions after a bare same-person answer",async()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;
  mocks.run.mockClear();mocks.run.mockResolvedValue({reply:JSON.stringify({...assessment,answerQuote:"same person",changes:{notes:saved.notes+"\n\n"+s.mutation.contact.relationshipSummary}})});
  const r=await assessContactSnapshot("owner",s,"same person");
  expect(r.action).toBe("apply");expect(r.patch.notes).toBe(saved.notes+"\n\n"+s.sources[0].body);expect(r.reconciliation.identityConfirmed).toBe(true);
  expect(r.reconciliation.targetContactId).toBe("emi");expect(r.reconciliation.question).toBeUndefined();
 });
 it("accepts exact proposed notes even when the candidate also has a summary",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();s.mutation.contact.notes="Optional group dinner on December 18.";
  const r=decideContactReconciliation(s,{...assessment,answerQuote:"Same person; add the notes.",changes:{notes:s.mutation.contact.notes}},"Same person; add the notes.");
  expect(r.action).toBe("apply");expect(r.patch.notes).toBe(saved.notes+"\n\n"+s.mutation.contact.notes);
 });
 it("normalizes an exact server-built additive notes patch without duplicating saved notes",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();const incoming=s.mutation.contact.relationshipSummary!;
  const r=decideContactReconciliation(s,{...assessment,answerQuote:"Same person; add the seminar detail.",changes:{notes:saved.notes+"\n\n"+incoming}},"Same person; add the seminar detail.");
  expect(r.action).toBe("apply");expect(r.patch.notes).toBe(saved.notes+"\n\n"+incoming);
 });
 it("keeps remembered identity separate from unresolved facts",()=>{
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;
  s.decisions=[{identity_key:contactIdentityKey(s.mutation.contact),contact_id:"emi",decision:"same"}];
  const r=decideContactReconciliation(s,{...assessment,identity:"uncertain",highConfidence:false,question:"Is this the same person?"});
  expect(r.reconciliation.identityConfirmed).toBe(true);expect(r.reconciliation.question).not.toMatch(/same person/i);
 });
});
it.each(["same person", "Same person.", "是同一个人", "同じ人です"])("persists an identity-only answer through the guarded commit: %s",async answer=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;
 const q:any={};for(const k of ["select","eq"])q[k]=()=>q;q.maybeSingle=async()=>({data:null,error:null});
 const rpc=vi.fn(async(name:string)=>({data:name==="om_contact_reconciliation_snapshot"?s:{status:"question"},error:null}));
 mocks.run.mockClear();mocks.run.mockResolvedValue({reply:JSON.stringify(assessment)});
 await answerContactProposal("owner","p",{mutationId:"m",answer,expectedUpdatedAt:s.proposalUpdatedAt,idempotencyKey:"00000000-0000-4000-8000-000000000011"},{from:()=>q,rpc} as never);
 expect(rpc).toHaveBeenLastCalledWith("om_commit_contact_reconciliation",expect.objectContaining({p_user_id:"owner",p_answer:answer,p_fingerprint:s.fingerprint,p_expected:s.proposalUpdatedAt,p_result:expect.objectContaining({action:"apply",patch:expect.objectContaining({notes:saved.notes+"\n\n"+s.sources[0].body}),reconciliation:expect.objectContaining({identityConfirmed:true,targetContactId:"emi"})})}));
 expect(mocks.run).toHaveBeenCalledTimes(1);
});
it.each(["That is the same person, but I also have other TA jobs for other professors.","same person; context follows","是同一个人，我还有别的助教工作"])("honors an explicit same-person opening even when the model is unsure: %s",async answer=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;
 mocks.run.mockClear();mocks.run.mockResolvedValue({reply:JSON.stringify({identity:"uncertain",highConfidence:false,additive:false,reason:"Needs detail",question:"Should this be added?",changes:{}})});
 const r=await assessContactSnapshot("owner",s,answer);
 expect(r.reconciliation.identityConfirmed).not.toBe(false);expect(r.reconciliation.targetContactId).toBe("emi");
 expect(r.reconciliation.question??"").not.toMatch(/existing person, or does it need correcting/);
 expect(r.action).toBe("apply");expect(r.patch.notes).toContain(s.sources[0].body);
});
it("does not treat a non-opening mention of same person as identity confirmation",async()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;
 mocks.run.mockClear();mocks.run.mockResolvedValue({reply:JSON.stringify({identity:"uncertain",highConfidence:false,additive:false,reason:"Needs detail",question:"Is this the same person?",changes:{}})});
 const r=await assessContactSnapshot("owner",s,"Not sure if this is the same person");
 expect(r.action).toBe("review");
 mocks.run.mockResolvedValue({reply:JSON.stringify(assessment)}); // later tests rely on the default assessment
});
it("preserves existing semantic conflicts after a bare identity confirmation",async()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
 s.mutation.contact.relationshipSummary="The seminar now meets on Wednesday.";s.sources[0].body=s.mutation.contact.relationshipSummary;
 const conflict={field:"notes",existingValue:"Tuesday",incomingValue:"Wednesday"};
 s.mutation.contactReconciliation={classification:"clarification",candidateContactIds:["emi"],changes:{},conflicts:[conflict],evidence:[],reason:"Conflicting dates"};
 const r=await assessContactSnapshot("owner",s,"same person");
 expect(r.action).toBe("review");expect(r.patch).toEqual({});expect(r.reconciliation.resolved).toBe(false);expect(r.reconciliation.conflicts).toContainEqual(conflict);
 expect(r.reconciliation.identityConfirmed).toBe(true);expect(r.reconciliation.question).toContain("conflicting");
});
it("does not guess which namesake a bare same-person answer refers to",async()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();delete s.mutation.contact.email;s.contacts.push({...saved,id:"other"});
 mocks.run.mockClear();mocks.run.mockResolvedValue({reply:JSON.stringify({identity:"uncertain",highConfidence:false,additive:false,reason:"Two candidates",question:"Which saved person?"})});
 const r=await assessContactSnapshot("owner",s,"same person");
 expect(mocks.run).toHaveBeenCalledTimes(1);expect(r.action).toBe("review");expect(r.reconciliation.identityConfirmed).not.toBe(true);
});
it("rejects a merged notes patch that contains any invented addition",()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
 const incoming=s.mutation.contact.relationshipSummary;
 expect(()=>decideContactReconciliation(s,{...assessment,answerQuote:"add the detail",changes:{notes:saved.notes+"\n\n"+incoming+" Invented."}},"add the detail")).toThrow("CONTACT_UNSUPPORTED_ANSWER_CHANGE");
});
it("applies sourced notes while leaving an affiliation conflict open",()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();s.mutation.contact.organization="Another university";s.sources[0].body+=" Another university";
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
 expect(r.action).toBe("apply");expect(r.patch.notes).toBe(saved.notes+"\n\n"+s.mutation.contact.relationshipSummary);
 expect(r.patch).not.toHaveProperty("organization");expect(r.reconciliation.resolved).toBe(false);
 expect(r.reconciliation.conflicts).toContainEqual({field:"organization",existingValue:"Hollin",incomingValue:"Another university"});
 expect(r.reconciliation.question).toContain("conflicting");
});
it("adds a sourced event to notes but never promotes it or plain notes into empty relationship context",()=>{
 const event="石田先生が契約変更後に開始する方針に同意";
 for(const field of ["notes","relationshipSummary"] as const){
  const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
  s.contacts=[{...saved,relationship_summary:""}];
  s.mutation.contact={...s.mutation.contact,notes:"",relationshipSummary:undefined,[field]:event};s.sources=[{kind:"email",id:"e",body:event,verified:true}];
  const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
  expect(r.patch.notes).toBe(saved.notes+"\n\n"+event);expect(r.patch).not.toHaveProperty("relationshipSummary");
 }
});
it("fills empty relationship context only from a lasting proposed summary",()=>{
 const s=snapshot();s.contacts=[{...saved,relationship_summary:""}];
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
 expect(r.patch.relationshipSummary).toBe("Emi Kurata cohosts the Tuesday seminar with Prof. Prescott.");
});
it("does not apply unsupported additions or ask the owner to approve them",()=>{
 const s=snapshot();s.sources=[];s.sourceVerified=false;
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
 expect(r.action).toBe("known");expect(r.patch).toEqual({});expect(r.reconciliation.question).toBeUndefined();
});
it("adds only sourced distinct claims and preserves tentative wording",()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
 const first="Prescott is exploring joint Tuesday sessions for Fall 2026.";
 const second="An optional group dinner is planned for December 18.";
 s.mutation.contact.relationshipSummary=first+" "+second+" "+first+" Invented guaranteed attendance.";
 s.sources=[{kind:"email",id:"e",body:first+" "+second,verified:true}];
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
 expect(r.patch.notes).toBe(saved.notes+"\n\n"+first+"\n\n"+second);expect(r.reconciliation.resolved).toBe(true);
});
it("does not apply a semantically conflicting notes claim alongside supported notes",()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
 const bad="The seminar now meets on Wednesday.";const good="An optional dinner is planned for December 18.";
 s.mutation.contact.relationshipSummary=bad+" "+good;s.sources[0].body=bad+" "+good;
 const conflict={field:"notes",existingValue:"Tuesday",incomingValue:"Wednesday"};
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person",conflicts:[conflict]},"same person");
 expect(r.action).toBe("apply");expect(r.patch.notes).toBe(saved.notes+"\n\n"+good);
 expect(r.reconciliation.conflicts).toEqual([conflict]);expect(r.reconciliation.resolved).toBe(false);
});
it("adds a sourced first email but keeps alternate saved-address changes for review",()=>{
 const s=snapshot();s.contacts[0].email=undefined;s.sources[0].body+=" emi@example.org";
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
 expect(r.patch.email).toBe("emi@example.org");expect(r.reconciliation.conflicts).toEqual([]);
});
it("ignores model-authored changes when applying identity-confirmed additions",()=>{
 const r=decideContactReconciliation(snapshot(),{...assessment,answerQuote:"same person",changes:{organization:"Invented institution"}},"same person");
 expect(r.patch).not.toHaveProperty("organization");expect(r.action).toBe("apply");
});
it("retains separate supported candidate notes as well as relationship summary",()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();const detail="An optional dinner is planned for December 18.";
 s.mutation.contact.notes=detail;s.sources[0].body+=" "+detail;
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
 expect(r.patch.notes).toBe(saved.notes+"\n\n"+s.mutation.contact.relationshipSummary+"\n\n"+detail);
});
it("ignores bare email domains as affiliations including stale semantic conflicts",()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
 s.mutation.contact.organization="gmail.com";
 const conflict={field:"organization",existingValue:"Hollin",incomingValue:"gmail.com"};
 const r=decideContactReconciliation(s,{...assessment,conflicts:[conflict]});
 expect(r.reconciliation.conflicts).toEqual([]);expect(r.patch).not.toHaveProperty("organization");expect(r.action).toBe("apply");
});
it("adds a sourced alternate email after identity confirmation without replacing the primary",()=>{
 const s=snapshot();if(s.mutation.kind!=="create_contact")throw Error();
 s.mutation.contact.email="alternate@gmail.com";s.sources[0].body+=" alternate@gmail.com";
 const r=decideContactReconciliation(s,{...assessment,answerQuote:"same person"},"same person");
 expect(r.patch.email).toBe("alternate@gmail.com");expect(r.reconciliation.conflicts).toEqual([]);expect(r.action).toBe("apply");
 expect(s.contacts[0].email).toBe("emi@example.org");
});