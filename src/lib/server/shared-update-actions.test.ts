// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
const identity=vi.hoisted(()=>({groups:vi.fn()}));
vi.mock("./suggestion-identity",()=>({suggestionReviewGroups:identity.groups}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:vi.fn()}));
import {readSharedUpdateActions,hideUpdateNews,hiddenUpdateNews} from "./shared-update-actions";
type Row=Record<string,any>;
let tables:Record<string,Row[]>, calls:Array<{table:string;owner:unknown;write:boolean}>;
function database(){return {from(table:string){
 const filters:Array<(row:Row)=>boolean>=[];let owner:unknown;let patch:Row|undefined;let single=false;
 const query={select(){return query;},eq(key:string,value:unknown){if(key==="user_id")owner=value;filters.push(row=>row[key]===value);return query;},neq(key:string,value:unknown){filters.push(row=>row[key]!==value);return query;},in(key:string,values:unknown[]){filters.push(row=>values.includes(row[key]));return query;},filter(key:string,_operator:string,value:string){filters.push(row=>JSON.stringify(row[key])===value);return query;},maybeSingle(){single=true;return query;},update(value:Row){patch=value;return query;},then(resolve:(value:unknown)=>unknown){calls.push({table,owner,write:!!patch});const found=(tables[table]??[]).filter(row=>filters.every(filter=>filter(row)));if(patch)for(const row of found)Object.assign(row,patch);return Promise.resolve({data:single?found[0]??null:found,error:null}).then(resolve);}};return query;}} as never;}
const batch={id:"p",user_id:"owner",title:"Club",status:"pending",source_message_id:"email",primary_item_kind:"create_calendar_item"};
const mutation={id:"m",user_id:"owner",proposal_batch_id:"p",kind:"create_calendar_item",payload:{calendarItem:{title:"Club",startsAt:"2026-11-10T06:15:00Z"}}};
beforeEach(()=>{identity.groups.mockResolvedValue(new Map());calls=[];tables={workspace_proposal_batches:[{...batch}],workspace_proposal_sources:[{user_id:"owner",proposal_batch_id:"p",email_message_id:"copy"}],pending_workspace_mutations:[structuredClone(mutation)]};});
it("uses the same canonical action across original and duplicate source emails and never writes on read",async()=>{
 const db=database();const original=await readSharedUpdateActions("owner",["email"],db);const copy=await readSharedUpdateActions("owner",["copy"],db);
 expect(original[0].id).toBe(copy[0].id);expect(copy[0]).toMatchObject({proposalId:"p",mutationId:"m",state:"review"});
 expect(calls.every(call=>call.owner==="owner"&&!call.write)).toBe(true);
});
it("reflects canonical approval on reload while retaining an unrelated pending action",async()=>{
 tables.pending_workspace_mutations=[{...mutation,id:"reply-task",kind:"create_task",payload:{task:{title:"Prepare"}}}];
 tables.workspace_proposal_batches[0].status="partially_approved";
 tables.workspace_object_source_refs=[{user_id:"owner",proposal_batch_id:"p",object_type:"calendar_item",object_id:"event"}];
 tables.workspace_calendar_items=[{user_id:"owner",id:"event",starts_at:"2026-11-10T06:15:00Z"}];
 const actions=await readSharedUpdateActions("owner",["email"],database());
 expect(actions).toEqual(expect.arrayContaining([expect.objectContaining({kind:"task",state:"review"}),expect.objectContaining({kind:"calendar",state:"saved",object:{objectType:"calendar_item",objectId:"event"},startsAt:"2026-11-10T06:15:00Z"})]));
});
it("uses the persisted selected-dismissal snapshot without dismissing another action",async()=>{
 tables.pending_workspace_mutations=[{...mutation,id:"other",kind:"create_task",payload:{}}];
 tables.approval_queue_state=[{user_id:"owner",kind:"proposal",item_id:"p",snapshot:{mutations:[mutation]}}];
 const actions=await readSharedUpdateActions("owner",["email"],database());
 expect(actions.find(action=>action.mutationId==="m")?.state).toBe("dismissed");
 expect(actions.find(action=>action.mutationId==="other")?.state).toBe("review");
});
it("does not leak another tenant's proposals or treat a removed calendar item as saved",async()=>{
 tables.workspace_proposal_batches.push({...batch,id:"foreign",user_id:"other"});
 tables.workspace_proposal_sources.push({user_id:"other",proposal_batch_id:"foreign",email_message_id:"email"});
 tables.pending_workspace_mutations.push({...mutation,id:"foreign-m",proposal_batch_id:"foreign",user_id:"other"});
 tables.workspace_object_source_refs=[{user_id:"owner",proposal_batch_id:"p",object_type:"calendar_item",object_id:"deleted"}];
 const actions=await readSharedUpdateActions("owner",["email"],database());
 expect(actions).toHaveLength(1);expect(actions[0].proposalId).toBe("p");
 expect(await readSharedUpdateActions("intruder",["email"],database())).toEqual([]);
});
it("hides one publication durably and preserves all proposal state and later developments",async()=>{
 tables.manager_conversation_messages=[{id:"news",user_id:"owner",role:"assistant",metadata:{calendarGap:{sourceId:"email"},retained:"value"}},{id:"later",user_id:"owner",role:"assistant",metadata:{calendarGap:{sourceId:"email"}}}];
 const before=structuredClone(tables.pending_workspace_mutations);const db=database();
 expect(await hideUpdateNews("other","news",db)).toBe(false);
 expect(await hideUpdateNews("owner","news",db)).toBe(true);
 expect(await hiddenUpdateNews("owner",["news","later"],db)).toEqual(["news"]);
 expect(tables.pending_workspace_mutations).toEqual(before);
 expect(tables.manager_conversation_messages[0].metadata.retained).toBe("value");
 expect(calls.filter(call=>call.write).every(call=>call.table==="manager_conversation_messages"&&call.owner==="owner")).toBe(true);
});

it("opens one canonical review for an unresolved duplicate group",async()=>{
 tables.workspace_proposal_batches.push({...batch,id:"member",source_message_id:"copy"});
 tables.workspace_proposal_sources.push({user_id:"owner",proposal_batch_id:"member",email_message_id:"copy"});
 tables.pending_workspace_mutations.push({...mutation,id:"member-m",proposal_batch_id:"member"});
 identity.groups.mockResolvedValue(new Map([["p",{id:"g",leaderId:"p"}],["member",{id:"g",leaderId:"p"}]]));
 const actions=await readSharedUpdateActions("owner",["email","copy"],database());
 expect(actions).toHaveLength(1);expect(actions[0].proposalId).toBe("p");expect(actions[0].sourceIds).toEqual(expect.arrayContaining(["email","copy"]));
});

it("withholds a linked review until the proposal is admitted", async () => {
  tables.workspace_proposal_batches[0].suggestion_admission_required = true;
  const db = database();
  expect(await readSharedUpdateActions("owner", ["email"], db)).toEqual([]);
  tables.workspace_proposal_batches[0].suggestion_admission_required = false;
  expect(await readSharedUpdateActions("owner", ["email"], db)).toMatchObject([{ proposalId: "p", state: "review" }]);
});
