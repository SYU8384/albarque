import { beforeEach, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({managed:vi.fn(),packet:vi.fn(),update:vi.fn(),draft:vi.fn(),generate:vi.fn(),contacts:vi.fn(),candidates:vi.fn(),assess:vi.fn()}));
vi.mock("./llm-admin-store",()=>({getLlmSnapshot:vi.fn(async()=>({}))}));
vi.mock("@/lib/llm-routing",()=>({planLlmCandidates:mocks.candidates}));
vi.mock("./ai-capabilities",()=>({canRunAiJob:vi.fn(async()=>true)}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:vi.fn()}));
vi.mock("./email-work-store",()=>({createEmailWorkReviewPacket:mocks.assess,listManagedLinksForEmail:mocks.managed}));
vi.mock("./review-store",()=>({getReviewPacket:mocks.packet,updateReviewPacket:mocks.update}));
vi.mock("./workspace-domain-store",()=>({listRelationships:mocks.contacts,listProjects:vi.fn(async()=>[])}));
vi.mock("./email-drafts",()=>({getReplyDraftForMessage:mocks.draft,generateDraftForEmailMessage:mocks.generate}));
vi.mock("./email-inbox-projection",()=>({getInboxMessageDetail:vi.fn(async()=>({id:"mail"}))}));
vi.mock("./manager-updates",()=>({available:vi.fn(async()=>true)}));
import { getProactiveActions, prepareProactiveAction, confirmProactiveAction, processProactiveActionJobs } from "./manager-updates-actions";
function database(current=true){const calls:Array<{table:string;filters:Record<string,unknown>;patch?:unknown}>=[];
 const db={rpc:vi.fn(async(name:string)=>({data:name==="om_proactive_actions_current"?current:true,error:null})),from(table:string){const filters:Record<string,unknown>={};let patch:unknown;
  const q={select(){return q;},eq(k:string,v:unknown){filters[k]=v;return q;},not(){return q;},neq(){return q;},gt(){return q;},or(){return q;},order(){return q;},limit(){return q;},update(v:unknown){patch=v;return q;},single(){return q;},maybeSingle(){return q;},then(resolve:(v:unknown)=>unknown){calls.push({table,filters,patch});const owner=filters.user_id==="owner";let data:unknown=null;
   if(owner&&table==="manager_proactive_events")data={id:"event",message_id:"mail",source_version:"v1",dismissed_at:null};
   if(owner&&table==="email_messages")data={id:"mail",sender:"prof@example.test",subject:"Meeting",received_at:"2026-10-14T00:00:00Z",gmail_thread_id:null};
   if(owner&&table==="manager_proactive_action_jobs")data={status:"succeeded",result_json:{replySuggested:true}};
   if(owner&&table==="manager_proactive_settings")data={time_zone:"Asia/Tokyo",locale:"en",paused:false,muted_senders:[]};
   if(table==="email_drafts")data=[];
   return Promise.resolve({data,error:null}).then(resolve);}};return q;}};
 return {db:db as unknown as Parameters<typeof getProactiveActions>[2],calls};}
beforeEach(()=>{vi.clearAllMocks();mocks.candidates.mockReturnValue([]);mocks.managed.mockResolvedValue({links:[],packets:[]});mocks.contacts.mockResolvedValue([]);mocks.draft.mockResolvedValue(null);mocks.update.mockResolvedValue({status:"approved"});});
it("does not claim or consume job retries while the Manager model is unavailable",async()=>{const {db}=database();expect(await processProactiveActionJobs(db)).toEqual([{outcome:"waiting_for_manager_model"}]);expect(db?.rpc).not.toHaveBeenCalledWith("om_claim_proactive_actions",expect.anything());});
it("leaves background jobs waiting during a degraded recovery probe",async()=>{mocks.candidates.mockReturnValue([{connection:{health:"degraded"}}]);const {db}=database();expect(await processProactiveActionJobs(db)).toEqual([{outcome:"waiting_for_manager_model"}]);expect(db?.rpc).not.toHaveBeenCalledWith("om_claim_proactive_actions",expect.anything());});
it("does not infer or prepare replies while retrieving status",async()=>{const {db}=database();const result=await getProactiveActions("owner","event",db);expect(result.actions.map(a=>a.kind)).toEqual(["reply"]);expect(mocks.generate).not.toHaveBeenCalled();});
it("rejects a foreign highlight before resolving any actions",async()=>{await expect(getProactiveActions("other","event",database().db)).rejects.toThrow("Highlight not found");expect(mocks.managed).not.toHaveBeenCalled();});
it("reopens sent replies without generating another draft",async()=>{mocks.draft.mockResolvedValue({id:"sent",state:"sent"});const prepared=await prepareProactiveAction("owner","event","reply",database().db);expect(prepared).toMatchObject({draft:{id:"sent",state:"sent"}});expect(mocks.generate).not.toHaveBeenCalled();});
it("rejects changed sources before draft preparation",async()=>{await expect(prepareProactiveAction("owner","event","reply",database(false).db)).rejects.toThrow("source changed");expect(mocks.generate).not.toHaveBeenCalled();});
it("recognizes a contact by an alternate address",async()=>{mocks.contacts.mockResolvedValue([{id:"prof",label:"Professor",email:"primary@example.test",identities:[{type:"email",value:"prof@example.test"}]}]);expect((await getProactiveActions("owner","event",database().db)).actions).toContainEqual(expect.objectContaining({kind:"contact",state:"saved",object:{objectType:"relationship",objectId:"prof"}}));});
it("approves only the selected change from a grouped packet",async()=>{const packet={id:"packet",title:"Meeting",status:"pending",updatedAt:"v1",proposalDependencies:[],knowledgeSuggestions:[],mutations:[{id:"task",kind:"create_task",task:{title:"Review research",status:"open",owner:"user",priority:"medium"}},{id:"project",kind:"create_plan",plan:{title:"Research project"}}]};mocks.packet.mockResolvedValue(packet);mocks.managed.mockResolvedValue({links:[],packets:[packet]});await confirmProactiveAction("owner","event","proposal:packet:task",{expectedUpdatedAt:"v1",fields:{title:"Check research"}},database().db);expect(mocks.update).toHaveBeenCalledWith("owner","packet",expect.objectContaining({selectedMutationIds:["task"]}),expect.anything(),{taskOnly:true,contextual:true});});
it("rejects unreviewed dependency ids before modifying the packet",async()=>{const packet={id:"packet",title:"Meeting",status:"pending",updatedAt:"v1",proposalDependencies:[],knowledgeSuggestions:[],mutations:[{id:"task",kind:"create_task",task:{title:"Review research"}}]};mocks.packet.mockResolvedValue(packet);mocks.managed.mockResolvedValue({links:[],packets:[packet]});const {db,calls}=database();await expect(confirmProactiveAction("owner","event","proposal:packet:task",{expectedUpdatedAt:"v1",acceptedMutationIds:["foreign"]},db)).rejects.toThrow("required changes");expect(calls.filter(c=>c.table==="pending_workspace_mutations"&&c.patch)).toHaveLength(0);});

it("opens an existing draft even when its highlight source changed",async()=>{mocks.draft.mockResolvedValue({id:"draft-1",state:"draft"});const prepared=await prepareProactiveAction("owner","event","reply",database(false).db);expect(prepared).toMatchObject({draft:{id:"draft-1"},sourceChanged:true});expect(mocks.generate).not.toHaveBeenCalled();});

it("does not generate a missing draft in the view endpoint",async()=>{await expect(prepareProactiveAction("owner","event","reply",database().db)).rejects.toThrow("Make draft");expect(mocks.generate).not.toHaveBeenCalled();});

function claimedAction(){const {db,calls}=database();const job={id:"action",user_id:"owner",event_id:"event",source_version:"v1",lease_token:"lease",attempts:1,created_at:new Date().toISOString()};(db as any).rpc=vi.fn(async(name:string)=>({data:name==="om_claim_proactive_actions"?[job]:true,error:null}));mocks.candidates.mockReturnValue([{connection:{health:"working"}}]);return {db,calls,job};}
it("allows a 70-second suggestion to finish within the existing action lease",async()=>{
 vi.useFakeTimers();try{const {db,calls}=claimedAction();mocks.assess.mockImplementation(async(_u,_id,_db,o)=>new Promise((resolve,reject)=>{setTimeout(()=>resolve(null),70000);setTimeout(()=>reject(new Error("LLM_BLOCKED: unreachable")),o.timeoutMs);}));const pending=processProactiveActionJobs(db);await vi.advanceTimersByTimeAsync(70000);expect(await pending).toContainEqual(expect.objectContaining({ok:true,outcome:"assessed"}));expect(calls.some(c=>(c.patch as any)?.status==="succeeded")).toBe(true);}finally{vi.useRealTimers();}
});
it.each(["LLM_BLOCKED: capacity_wait","LLM_BLOCKED: connection_resolution_unavailable"])("defers %s without charging a non-started action attempt",async error=>{
 const {db,calls}=claimedAction();mocks.assess.mockRejectedValue(new Error(error));await processProactiveActionJobs(db);expect(calls).toContainEqual(expect.objectContaining({table:"manager_proactive_action_jobs",patch:expect.objectContaining({status:"pending",attempts:0})}));
});
it("stops an uncertain action without requeuing or refunding started inference",async()=>{
 const {db,calls}=claimedAction();mocks.assess.mockRejectedValue(new Error("LLM_UNCERTAIN: automatic_uncertain"));await processProactiveActionJobs(db);expect(calls).toContainEqual(expect.objectContaining({table:"manager_proactive_action_jobs",patch:expect.objectContaining({status:"dead_lettered"})}));expect(calls.some(c=>(c.patch as any)?.attempts===0)).toBe(false);
});