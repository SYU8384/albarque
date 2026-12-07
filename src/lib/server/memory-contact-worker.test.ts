vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import {beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({run:vi.fn(),snapshot:vi.fn(),candidates:vi.fn()}));
vi.mock("./agent-invocation",()=>({runAgentWorkflow:mocks.run}));
vi.mock("./llm-admin-store",()=>({getLlmSnapshot:mocks.snapshot}));
vi.mock("@/lib/llm-routing",()=>({planLlmCandidates:mocks.candidates}));
import {processMemoryContactJobs} from "./memory-contact-proposals";
const body="Advisor (a@example.com, City University) is the user's sub-advisor for Fall 2026.";
const proposal={id:"m",kind:"create_contact",reason:"Ongoing advisory relationship",evidence:[body],contact:{label:"Advisor",email:"a@example.com",organization:"City University",relationshipSummary:body}};
const answer={reply:"",citations:[],proposedMutations:[proposal]};
const job={id:"j",user_id:"u",entry_id:"e",revision:3,attempts:1,lease_token:"lease"};
function database(entry:unknown={id:"e",revision:3,status:"suggested",body_md:body}){
 const q={select:vi.fn(),eq:vi.fn(),single:vi.fn(),maybeSingle:vi.fn()};q.select.mockReturnValue(q);q.eq.mockReturnValue(q);q.single.mockResolvedValue({data:entry,error:null});q.maybeSingle.mockResolvedValue({data:entry,error:null});
 const db={from:vi.fn((_table:string)=>q),rpc:vi.fn(async(name:string):Promise<{data:unknown;error:null}>=>({data:name==="om_claim_memory_contact_enrichment"?[job]:name==="om_memory_contact_owner"?{names:[],emails:[]}:0,error:null}))};return {...db,q};
}
beforeEach(()=>{vi.clearAllMocks();mocks.snapshot.mockResolvedValue({});mocks.candidates.mockReturnValue([{}]);mocks.run.mockResolvedValue(answer);});
describe("automatic memory-contact extraction",()=>{
 it("leaves recurring-context relationships to their atomic publisher",async()=>{const db=database({id:"e",revision:3,status:"active",body_md:body,reconciliation:{recurringContext:{identity:"recurring:person:advisor"}}});await processMemoryContactJobs(1,db as never);expect(mocks.run).not.toHaveBeenCalled();expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[],p_error:null}));});
 it("corrects flattened email quotes using only literal memory evidence",async()=>{
  const db=database();const rpc=db.rpc.getMockImplementation()!;
  const mail="Advisor, PhD\nCity University";
  db.rpc.mockImplementation(async(name:string)=>name==="om_memory_contact_sources"?{data:[{id:"mail",hash:"verified",body:mail}],error:null}:rpc(name));
  const invalid={...answer,proposedMutations:[{...proposal,evidence:[body,"Advisor, PhD City University"]}]};
  mocks.run.mockImplementation(async(_u,_p,options)=>{
   const candidate=options.backgroundPrompt.includes('"sources":[]')?answer:invalid;
   return options.validateResponse(candidate)?candidate:{error:"LLM_BLOCKED: assessment_validation_failed"};
  });
  await processMemoryContactJobs(1,db as never);
  expect(mocks.run).toHaveBeenCalledTimes(2);
  expect(mocks.run.mock.calls[1][2].backgroundPrompt).toContain('"sources":[]');
  expect(mocks.run.mock.calls[1][2].validateResponse(invalid)).toBe(false);
  expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[expect.objectContaining({label:"Advisor",evidence:[body]})],p_error:null}));
 });
 it.each(["LLM_BLOCKED: unreachable","LLM_BLOCKED: assessment_validation_failed: Contact evidence did not match the memory source."])("retries %s with a memory-only prompt and strict field checks",async(last_error)=>{
  const db=database();const rpc=db.rpc.getMockImplementation()!;
  db.rpc.mockImplementation(async(name:string)=>name==="om_claim_memory_contact_enrichment"?{data:[{...job,last_error}],error:null}:name==="om_memory_contact_sources"?{data:[{id:"mail",hash:"verified",body:"Linked source not needed for this memory."}],error:null}:rpc(name));
  await processMemoryContactJobs(1,db as never);
  expect(mocks.run.mock.calls[0][2].backgroundPrompt).toContain('"sources":[]');
  const unsupported={...answer,proposedMutations:[{...proposal,contact:{...proposal.contact,email:"guessed@example.com"}}]};
  expect(mocks.run.mock.calls[0][2].validateResponse(unsupported)).toBe(false);
 });

 it("uses a smaller source context after a provider timeout without relaxing validation",async()=>{
  const db=database();const rpc=db.rpc.getMockImplementation()!;
  db.rpc.mockImplementation(async(name:string)=>name==="om_claim_memory_contact_enrichment"?{data:[{...job,last_error:"LLM_BLOCKED: unreachable"}],error:null}:name==="om_memory_contact_sources"?{data:[{id:"mail",hash:"verified",body:"日本語の長い原文".repeat(5000)}],error:null}:rpc(name));
  await processMemoryContactJobs(1,db as never);
  expect(Buffer.byteLength(mocks.run.mock.calls[0][2].backgroundPrompt)).toBeLessThanOrEqual(9000);
  expect(mocks.run.mock.calls[0][2]).toMatchObject({disableTools:true,maxInferenceAttempts:1,allowVerifiedRecoveryProbe:true});
 });
 it("does not offer an unquoted sender address as evidence for another memory person",async()=>{
  const db=database();const rpc=db.rpc.getMockImplementation()!;
  db.rpc.mockImplementation(async(name:string)=>name==="om_memory_contact_sources"?{data:[{id:"mail",hash:"verified",body:"A literal letter without an email address.",senderEmail:"unquoted@example.com",signature:"Advisor"}],error:null}:rpc(name));
  await processMemoryContactJobs(1,db as never);
  expect(mocks.run.mock.calls[0][2].backgroundPrompt).not.toContain('"senderEmail":"unquoted@example.com"');
  expect(mocks.run.mock.calls[0][2].backgroundPrompt).toContain('"allowedEmails":["a@example.com"]');
 });
 it("packs verified multilingual sources within the runtime byte budget",async()=>{
  const db=database(); const rpc=db.rpc.getMockImplementation()!;
  db.rpc.mockImplementation(async(name:string)=>name==="om_memory_contact_sources"?{data:Array.from({length:3},(_,i)=>({id:String(i),hash:"verified",body:"日本語の長いメール".repeat(6000),quote:"日本語の長いメール",senderEmail:"a@example.com",signature:"先生"})),error:null}:rpc(name));
  await processMemoryContactJobs(1,db as never);
  expect(Buffer.byteLength(mocks.run.mock.calls[0][2].backgroundPrompt)).toBeLessThanOrEqual(14000);
 });
 it("omits people found only in linked mail, while retaining strict validation for referenced people",async()=>{
  const source="Other Person is a colleague.";
  const candidate={...answer,proposedMutations:[{...proposal,evidence:[body,source],contact:{label:"Other Person",relationshipSummary:body}}]};
  const db=database();const rpc=db.rpc.getMockImplementation()!;
  db.rpc.mockImplementation(async(name:string)=>name==="om_memory_contact_sources"?{data:[{id:"mail",hash:"verified",body:source}],error:null}:rpc(name));
  mocks.run.mockImplementation(async(_u,_p,options)=>options.validateResponse(candidate)?candidate:{error:"LLM_BLOCKED: assessment_validation_failed"});
  await processMemoryContactJobs(1,db as never);
  expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[],p_error:null}));
 });
 it("excludes an owner signature even when the model suggests it without an address",async()=>{
  const db=database();const rpc=db.rpc.getMockImplementation()!;
  db.rpc.mockImplementation(async(name:string)=>name==="om_memory_contact_owner"?{data:{names:["Advisor"],emails:["owner@example.com"]},error:null}:rpc(name));
  await processMemoryContactJobs(1,db as never);
  expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[],p_error:null}));
 });
 it("omits unsupported optional affiliation and persists only evidence-grounded pending contacts",async()=>{
  const candidate={...answer,proposedMutations:[{...proposal,contact:{...proposal.contact,organization:"City University, Hollin",relationshipSummary:"A permanent advisor"}}]};
  mocks.run.mockImplementation(async(_u,_p,options)=>options.validateResponse(candidate)?candidate:{error:"LLM_BLOCKED: assessment_validation_failed"});const db=database();await processMemoryContactJobs(1,db as never);
  expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[expect.objectContaining({organization:undefined,relationshipSummary:body})],p_error:null}));
  expect(db.from.mock.calls.every(([table])=>table==="canonical_memory_entries")).toBe(true);
 });
 it("uses one fresh tools-disabled correction attempt for malformed JSON",async()=>{mocks.run.mockResolvedValueOnce({error:"LLM_BLOCKED: invalid_output"}).mockResolvedValueOnce(answer);const db=database();await processMemoryContactJobs(1,db as never);expect(mocks.run).toHaveBeenCalledTimes(2);for(const call of mocks.run.mock.calls)expect(call[2]).toMatchObject({disableTools:true,maxInferenceAttempts:1});expect(mocks.run.mock.calls[1][2].idempotencyKey).not.toBe(mocks.run.mock.calls[0][2].idempotencyKey);expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_error:null}));});
 it.each([null,{id:"e",revision:4,status:"suggested",body_md:body},{id:"e",revision:3,status:"deleted",body_md:body}])("skips missing, stale or deleted claimed sources",async(entry)=>{const db=database(entry);await processMemoryContactJobs(1,db as never);expect(mocks.run).not.toHaveBeenCalled();expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[],p_error:null}));});
 it("clears stale jobs even with no compatible provider, without claiming current jobs",async()=>{mocks.candidates.mockReturnValue([]);const db=database();await processMemoryContactJobs(1,db as never);expect(db.rpc).toHaveBeenCalledWith("om_skip_stale_memory_contacts",{p_limit:50});expect(db.rpc).not.toHaveBeenCalledWith("om_claim_memory_contact_enrichment",expect.anything());});
 it("rechecks the source before a fresh correction inference",async()=>{mocks.run.mockResolvedValue({error:"LLM_BLOCKED: invalid_output"});const db=database();db.q.maybeSingle.mockResolvedValueOnce({data:{id:"e",revision:3,status:"suggested",body_md:body},error:null}).mockResolvedValueOnce({data:{id:"e",revision:4,status:"deleted",body_md:body},error:null});await processMemoryContactJobs(1,db as never);expect(mocks.run).toHaveBeenCalledTimes(1);expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[],p_error:null}));});
 it("does not repair transport failures by issuing another inference",async()=>{mocks.run.mockResolvedValue({error:"LLM_BLOCKED: unreachable"});const db=database();await processMemoryContactJobs(1,db as never);expect(mocks.run).toHaveBeenCalledTimes(1);expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[],p_error:"LLM_BLOCKED: unreachable"}));});
 it("withholds unsupported identities after the bounded correction attempt",async()=>{const invalid={...answer,proposedMutations:[{...proposal,contact:{...proposal.contact,email:"invented@example.com"}}]};mocks.run.mockImplementation(async(_u,_p,options)=>options.validateResponse(invalid)?invalid:{error:"LLM_BLOCKED: assessment_validation_failed"});const db=database();await processMemoryContactJobs(1,db as never);expect(mocks.run).toHaveBeenCalledTimes(2);expect(db.rpc).toHaveBeenLastCalledWith("om_finish_memory_contacts",expect.objectContaining({p_contacts:[],p_error:expect.stringContaining("Contact identity is not evidenced")}));});
});
