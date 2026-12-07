import { beforeEach, describe, expect, it, vi } from "vitest";
import { personalAssessment } from "../work-suggestion-fixture";
import { suggestionTestDb } from "./work-suggestion-test-db";
const { list, hydrate, get, update } = vi.hoisted(() => ({ list: vi.fn(), hydrate: vi.fn(), get: vi.fn(), update: vi.fn() }));
vi.mock("./review-store", () => ({listTaskSuggestionCandidates:list,getReviewPacketsByIds:hydrate,getReviewPacket:get,updateReviewPacket:update}));
import { loadSuggestionContext } from "./work-suggestion-store";
import { listTaskSuggestionPage, resolveTaskSuggestion, TASK_SUGGESTION_LIMIT } from "./task-suggestions";
async function analyzedPage(userId: string, options: Parameters<typeof listTaskSuggestionPage>[1], db: ReturnType<typeof suggestionTestDb>) {
  const context = await loadSuggestionContext(userId, "m", db as never);
  db.rows.work_suggestion_assessments.forEach(row => row.context_fingerprint = context.fingerprint);
  return listTaskSuggestionPage(userId, options, db as never);
}
function fixture(count=1) {
  const mutations = Array.from({length:count},(_,i) => ({id:"t"+i,kind:"create_task",selected:true,task:{title:"Task "+i,sourceEmailMessageId:"m"}}));
  list.mockResolvedValue([{id:"p",title:"Packet",summary:"",sources:[{id:"wrong",sender:"Wrong source"}],mutations}]);
  hydrate.mockResolvedValue([{id:"p", title:"Packet", mutations}]);
  return suggestionTestDb({
    email_messages:[{id:"m",user_id:"u",sender:"a@example.com",subject:"Report",text_body:"Alex, please send your report. Applications close September 17.",received_at:"2026-09-05T00:00:00Z"}],
    work_suggestion_assessments:mutations.map(m => ({user_id:"u",proposal_id:"p",mutation_id:m.id,source_message_id:"m",assessment:personalAssessment(),context_fingerprint:"x",assessed_at:"assessment-v1"})),
    email_labels:[{id:"cat",user_id:"u",name:"Purple",kind:"custom",status:"active"}],
    email_message_labels:[{user_id:"u",message_id:"m",label_id:"cat",assignment_state:"applied"}],
  });
}
describe("suggestion feed", () => {
  it("keeps empty categories available and excludes any hidden category only in Default", async () => {
    const db=fixture();
    db.rows.email_labels.push({id:"vercel",user_id:"u",name:"Vercel",kind:"custom",status:"active",show_in_default_work:true});
    db.rows.email_labels[0].show_in_default_work=false;
    const hidden=await analyzedPage("u",{category:"default"},db as never);
    expect(hidden.categories.map(c=>c.name)).toEqual(["Purple","Vercel"]);
    expect(hidden.suggestions).toHaveLength(0);
    expect(hidden.counts.for_you).toBe(0);
    expect(hidden.hasUncategorized).toBe(false);
    expect((await analyzedPage("u",{category:"all"},db as never)).suggestions).toHaveLength(1);
    expect((await analyzedPage("u",{category:"cat"},db as never)).suggestions).toHaveLength(1);
    db.rows.email_message_labels.push({user_id:"u",message_id:"m",label_id:"vercel",assignment_state:"applied"});
    expect((await analyzedPage("u",{category:"default"},db as never)).suggestions).toHaveLength(0);
    db.rows.email_labels[0].name="Renamed";
    expect((await analyzedPage("u",{category:"default"},db as never)).suggestions).toHaveLength(0);
    db.rows.email_labels[0].status="archived";
    expect((await analyzedPage("u",{category:"default"},db as never)).suggestions).toHaveLength(1);
  });
  it("keeps Uncategorized conditional and respects its separate visibility",async()=>{
    const db=fixture(); db.rows.email_message_labels=[];
    db.rows.work_suggestion_settings=[{user_id:"u",show_uncategorized:false}];
    const result=await analyzedPage("u",{category:"default"},db as never);
    expect(result.hasUncategorized).toBe(true);expect(result.suggestions).toHaveLength(0);
    expect((await analyzedPage("u",{category:"uncategorized"},db as never)).suggestions).toHaveLength(1);
  });
  it("hydrates only the returned page's proposals",async()=>{
    const db=fixture(25);
    const candidates=await list();
    list.mockResolvedValue(candidates[0].mutations.map((m:any,i:number)=>({id:"p"+i,title:"Packet",mutations:[m]})));
    db.rows.work_suggestion_assessments.forEach((r,i)=>r.proposal_id="p"+i);
    await analyzedPage("u",{page:2},db as never);
    expect(hydrate.mock.calls.at(-1)?.[1]).toHaveLength(5);
  });
  it("ranks both lanes before paginating the combined feed", async () => {
    const db=fixture(25);
    db.rows.work_suggestion_assessments[24].assessment=personalAssessment({ownership:"none",ownershipEvidence:[],basis:"optional_opportunity",destination:"consider",helpKind:"decide",title:"Decide whether the session is worth attending",explanation:"An invitation with a relevant topic. We can compare its requirements.",deadlineDate:"2099-09-17",deadlineEvidence:[{messageId:"m",quote:"Applications close September 17."}]});
    const result=await analyzedPage("u",{destination:"all"},db as never);
    expect(result.suggestions).toHaveLength(20);
    expect(result.suggestions[0]).toMatchObject({mutationId:"t24",destination:"consider",title:"Decide whether the session is worth attending",summary:"An invitation with a relevant topic. We can compare its requirements."});
    expect(result.counts).toEqual({for_you:24,consider:1});
    expect((await analyzedPage("u",{destination:"all",page:2},db as never)).suggestions).toHaveLength(5);
    expect((await analyzedPage("u",{destination:"consider"},db as never)).suggestions).toHaveLength(1);
  });
  beforeEach(() => vi.clearAllMocks());
  it("uses action-specific sources and applied Inbox categories", async () => {
    const result=await analyzedPage("u",{},fixture() as never);
    expect(result.suggestions[0].source.id).toBe("m");
    expect(result.suggestions[0].categories[0].name).toBe("Purple");
  });
  it("filters before pagination and gives each destination its own count", async () => {
    const db=fixture(25);
    const page=await analyzedPage("u",{page:2,category:"cat"},db as never);
    expect(page.suggestions).toHaveLength(5);expect(page.counts.for_you).toBe(25);
    expect((await analyzedPage("u",{category:"uncategorized"},db as never)).suggestions).toHaveLength(0);
    expect(TASK_SUGGESTION_LIMIT).toBe(20);
  });
  it("hides legacy, rejected and explicitly suppressed suggestions", async () => {
    const db=fixture(3);
    db.rows.work_suggestion_assessments.shift();
    db.rows.workspace_task_suggestion_decisions=[{user_id:"u",proposal_batch_id:"p",mutation_id:"t1",status:"rejected"}];
    const result=await analyzedPage("u",{},db as never);
    expect(result.pendingAnalysis).toBe(1);expect(result.suggestions.map(s=>s.mutationId)).toEqual(["t2"]);
    db.rows.work_suggestion_rules=[{user_id:"u",scope:"sender",value:"a@example.com",mode:"off"}];
    expect((await analyzedPage("u",{},db as never)).suggestions).toHaveLength(0);
  });
  it("ignores suggested/archived category assignments and other tenants", async () => {
    const db=fixture();db.rows.email_message_labels[0].assignment_state="suggested";
    db.rows.work_suggestion_rules=[{user_id:"other",scope:"sender",value:"a@example.com",mode:"off"}];
    expect((await analyzedPage("u",{},db as never)).suggestions[0].categories).toHaveLength(0);
    db.rows.email_message_labels[0].assignment_state="applied";db.rows.email_labels[0].status="archived";
    expect((await analyzedPage("u",{},db as never)).suggestions[0].categories).toHaveLength(0);
  });
  it("rejects stale assessments and accepts only the chosen task without sibling knowledge", async () => {
    const db = fixture();
    get.mockResolvedValue({ id: "p", updatedAt: "packet-v1", mutations: [{ id: "t0", kind: "create_task", task: { title: "Task 0" } }] });
    await expect(resolveTaskSuggestion("u", { proposalId: "p", mutationId: "t0", action: "accept", expectedAssessmentAt: "old" }, db as never)).rejects.toThrow("analysis changed");
    expect(update).not.toHaveBeenCalled();
    update.mockResolvedValue({ packet: {} });
    await resolveTaskSuggestion("u", { proposalId: "p", mutationId: "t0", action: "accept", expectedAssessmentAt: "assessment-v1" }, db as never);
    expect(update).toHaveBeenCalledWith("u", "p", expect.objectContaining({ selectedMutationIds: ["t0"], action: "approve_selected" }), db, { taskOnly: true });
  });

});


it("hides stale and fabricated advice until reassessed, while returning current source metadata",async()=>{
  const db=fixture();
  const context=await loadSuggestionContext("u","m",db as never);
  db.rows.work_suggestion_assessments[0].context_fingerprint=context.fingerprint;
  const current=await listTaskSuggestionPage("u",{},db as never);
  expect(current.suggestions[0].evidenceSources).toEqual([expect.objectContaining({id:"m",sender:"a@example.com",subject:"Report"})]);
  db.rows.email_messages[0].text_body="The report is no longer needed.";
  const stale=await listTaskSuggestionPage("u",{},db as never);
  expect(stale.suggestions).toEqual([]);expect(stale.pendingAnalysis).toBe(1);
  db.rows.work_suggestion_assessments[0].context_fingerprint=(await loadSuggestionContext("u","m",db as never)).fingerprint;
  expect((await listTaskSuggestionPage("u",{},db as never)).suggestions).toEqual([]);
});
