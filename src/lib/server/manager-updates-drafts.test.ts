vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({draft:vi.fn(),generate:vi.fn(),freshness:vi.fn()}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:vi.fn()}));
vi.mock("./email-drafts",()=>({getReplyDraftForMessage:mocks.draft,generateDraftForEmailMessage:mocks.generate}));
vi.mock("./manager-updates-actions",()=>({proactiveReplyFreshness:mocks.freshness}));
import { enqueueProactiveDraft, listProactiveDraftJobs, processProactiveDraftJobs } from "./manager-updates-drafts";
const row={id:"job",user_id:"owner",event_id:"event",message_id:"mail",status:"queued",draft_id:null,error:null,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),lease_token:"lease",lease_expires_at:new Date(Date.now()+120000).toISOString()};
function database(owner=true,rows:typeof row[]=[row]){const calls:unknown[]=[];const rpc=vi.fn(async(name:string,args:unknown)=>{calls.push({name,args});return {data:name==="om_finish_proactive_draft"?[]:[row],error:null};});
 const from=vi.fn((table:string)=>{const q={select(){return q;},eq(){return q;},not(){return q;},gte(){return q;},order(){return q;},limit(){return q;},maybeSingle(){return q;},update(){return q;},then(resolve:(v:unknown)=>unknown){return Promise.resolve({data:table==="manager_proactive_events"?(owner?{message_id:"mail"}:null):rows,error:null}).then(resolve);}};return q;});
 return {db:{rpc,from} as unknown as NonNullable<Parameters<typeof enqueueProactiveDraft>[2]>,rpc,calls};}
beforeEach(()=>{vi.clearAllMocks();mocks.draft.mockResolvedValue(undefined);mocks.generate.mockResolvedValue({id:"draft"});mocks.freshness.mockResolvedValue({sourceChanged:false});});
it("returns existing saved drafts without enqueue or inference",async()=>{mocks.draft.mockResolvedValue({id:"draft"});const {db,rpc}=database();expect(await enqueueProactiveDraft("owner","event",db)).toEqual({draftId:"draft"});expect(rpc).not.toHaveBeenCalled();expect(mocks.generate).not.toHaveBeenCalled();});
it("enqueues quickly without inference and exposes no lease token",async()=>{const {db}=database();expect(await enqueueProactiveDraft("owner","event",db)).toEqual({job:expect.objectContaining({id:"job",status:"queued"})});expect((await enqueueProactiveDraft("owner","event",db)).job).not.toHaveProperty("lease_token");expect(mocks.generate).not.toHaveBeenCalled();});
it("rejects foreign events before draft lookup",async()=>{await expect(enqueueProactiveDraft("other","event",database(false).db)).rejects.toThrow("not found");expect(mocks.draft).not.toHaveBeenCalled();});
it("passes the fenced deadline to generation",async()=>{await processProactiveDraftJobs("job",database().db);expect(mocks.generate).toHaveBeenCalledWith("owner","mail",expect.objectContaining({backgroundJob:{id:"job",token:"lease",deadline:Date.parse(row.lease_expires_at)}}));});
it("never starts inference on changed sources",async()=>{mocks.freshness.mockResolvedValue({sourceChanged:true});const {db,rpc}=database();await processProactiveDraftJobs("job",db);expect(mocks.generate).not.toHaveBeenCalled();expect(rpc).toHaveBeenCalledWith("om_finish_proactive_draft",expect.objectContaining({p_error:"source_changed"}));});
it("a model failure is terminal rather than requeued",async()=>{mocks.generate.mockRejectedValue(new Error("LLM_BLOCKED: no_compatible_model"));const {db,rpc}=database();await processProactiveDraftJobs("job",db);expect(mocks.generate).toHaveBeenCalledTimes(1);expect(rpc).toHaveBeenCalledWith("om_finish_proactive_draft",expect.objectContaining({p_error:expect.stringContaining("Retry")}));});
it("reuses a draft that arrived before worker execution",async()=>{mocks.draft.mockResolvedValue({id:"existing"});const {db,rpc}=database();await processProactiveDraftJobs("job",db);expect(mocks.generate).not.toHaveBeenCalled();expect(rpc).toHaveBeenCalledWith("om_finish_proactive_draft",expect.objectContaining({p_existing_draft_id:"existing"}));});
it("lists owned public progress states without exposing worker credentials",async()=>{const {db}=database();expect((await listProactiveDraftJobs("owner",undefined,db))[0]).not.toHaveProperty("lease_token");});

it("returns only the latest retry for each source",async()=>{const {db}=database(true,[{...row,id:"new",status:"running"},{...row,id:"old",status:"failed"}]);const jobs=await listProactiveDraftJobs("owner",undefined,db);expect(jobs).toHaveLength(1);expect(jobs[0].id).toBe("new");});

it("reopens a dismissed reply only after owned fresh queue admission",async()=>{
 const {db,rpc}=database();await enqueueProactiveDraft("owner","event",db);
 expect(rpc.mock.calls.map(call=>call[0])).toEqual(["om_enqueue_proactive_draft","om_approval_allow_reply"]);
 expect(rpc).toHaveBeenCalledWith("om_approval_allow_reply",{p_user_id:"owner",p_message_id:"mail"});
});
it("does not revoke rejection when source admission fails",async()=>{
 const {db,rpc}=database();rpc.mockResolvedValueOnce({data:null,error:{message:"Source changed"}} as never);
 await expect(enqueueProactiveDraft("owner","event",db)).rejects.toThrow("Source changed");
 expect(rpc).toHaveBeenCalledTimes(1);expect(mocks.generate).not.toHaveBeenCalled();
});
