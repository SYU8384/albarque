import {createHash} from "node:crypto";
import {describe,it,expect,vi,beforeEach} from "vitest";
import type {CanonicalMemoryEntry} from "@/lib/types";
import {hasExplicitUserCorrection,parseAutomaticChange,tryAutomaticNotebookChange,processNotebookBatch} from "./memory-notebook";
const mock=vi.hoisted(()=>({run:vi.fn()}));
vi.mock("./agent-invocation",()=>({runAgentWorkflow:mock.run}));
const e=(id:string,bodyMd:string,status="active")=>({id,bodyMd,status,revision:1,section:"durable_memory",sensitivity:"normal",topicTitle:"Home",sourceType:"chat",firstObservedAt:"2026-01-01"} as CanonicalMemoryEntry);
const job={id:"job",user_id:"owner",lease_token:"token",attempts:1,anchor_cursor:"",candidate_cursor:""};
function dbFor(mode="safe",members: Array<{entryId:string;groupId:string;revision:number;manual?:boolean}>=[]){
 const rpc=vi.fn(async()=>({data:"receipt",error:null}));
 const db={rpc,from:vi.fn((name:string)=>{
  const query:Record<string,unknown>={};
  for(const k of ["select","eq","order"])query[k]=()=>query;
  query.maybeSingle=async()=>({data:name==="workspace_settings"?{memory_auto_mode:mode}:name==="memory_notebooks"?{revision:0,groups:[],members}:null,error:null});
  query.limit=async()=>({data:[],error:null});
  return query;
 })};
 return {db:db as never,rpc};
}
beforeEach(()=>{mock.run.mockReset();});
describe("automatic notebook changes",()=>{
  it("gives the real model enough time while keeping each notebook operation within its worker lease",async()=>{
  const {db,rpc}=dbFor();
  mock.run.mockImplementation(async(_user,_payload,options)=>{
    expect(options.timeoutMs).toBe(180000);
    expect(options.maxInferenceAttempts).toBe(1);
    expect(options.backgroundPrompt).toContain("reply MUST be a string containing the JSON result");
    expect(options.backgroundPrompt).toContain("Fixed foundation IDs are exactly user_profile and preferences");
    expect(options.validateResponse({reply:"{}",proposedMutations:[{type:"create_entry"}]})).toBe(false);
    expect(options.validateResponse({groupId:"user_profile",summary:""})).toBe(false);
    return {reply:JSON.stringify({groupId:"study",groupTitle:"Research & study",summary:"Attends a seminar."})};
  });
  await processNotebookBatch(job,[e("a","Attends a seminar.")],db);
  expect(mock.run).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith("om_edit_memory_notebook",expect.anything());
 });

 it("uses a fresh invocation identity when the surrounding memory inventory changes",async()=>{
  const {db}=dbFor();
  mock.run.mockResolvedValue({reply:JSON.stringify({groupId:"study",groupTitle:"Study",summary:"Attends a seminar."})});
  const anchor=e("a","Attends a seminar.");
  await processNotebookBatch(job,[anchor,{...e("b","Studies urbanism."),topicTitle:"Research"}],db);
  const firstKey=mock.run.mock.lastCall?.[2].idempotencyKey;
  await processNotebookBatch(job,[anchor,{...e("b","Studies urbanism."),topicTitle:"Doctoral research"}],db);
  expect(mock.run.mock.lastCall?.[2].idempotencyKey).not.toBe(firstKey);
 });
 it("compares eligible saved overlap even when an unsafe memory shares the candidate page",async()=>{
  const entries=[e("a","Enjoys tea."),e("b","Enjoys tea with breakfast."),e("c","Password is example.")];
  const {db}=dbFor("safe",entries.map(entry=>({entryId:entry.id,groupId:"other",revision:1})));
  mock.run.mockResolvedValue({reply:JSON.stringify({action:"separate"})});
  await processNotebookBatch({...job,anchor_cursor:"~saved:a"},entries,db);
  expect(mock.run).toHaveBeenCalledTimes(1);
  const context=mock.run.mock.lastCall?.[2].backgroundPrompt.split("\n\n").find((part:string)=>part.startsWith('{"selected":'));
  expect(JSON.parse(context).selected.map((entry:{id:string})=>entry.id)).toEqual(["a","b"]);
 });
 it("preserves explicitly placed memories during automatic saved-entry consolidation",async()=>{
  const entries=[e("a","Enjoys tea."),e("b","Enjoys tea with breakfast.")];
  const {db,rpc}=dbFor("safe",[{entryId:"a",groupId:"personal",revision:1,manual:true}]);
  expect(await tryAutomaticNotebookChange(job,entries,entries,db,"a")).toBe(false);
  expect(mock.run).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
 });
 it("allows a verified correction that retains the explicitly placed saved entry",async()=>{
  const quote="I moved to Tokyo.";
  const saved=e("a","Lives in Kyoto.");
  // Reviewed: MD5 here is a content fingerprint, not a secret.
  // nosemgrep: albarque-weak-hash-for-secret
  const incoming={...e("b","Lives in Tokyo.","suggested"),reconciliation:{sources:[{verified:true,sourceType:"chat",sourceLabel:"Chat",evidenceQuote:quote,sourceHash:createHash("md5").update(quote).digest("hex")}],targets:[],supersededIds:[],reason:"Correction"}};
  const {db,rpc}=dbFor("safe",[{entryId:"a",groupId:"personal",revision:1,manual:true}]);
  mock.run.mockResolvedValue({reply:JSON.stringify({action:"correction",ids:["a","b"],title:"Home",bodyMd:"Lives in Tokyo.",reason:"Explicit first-party correction."})});
  expect(await tryAutomaticNotebookChange(job,[saved,incoming],[saved,incoming],db,"b")).toBe(true);
  expect(rpc).toHaveBeenCalledWith("om_apply_memory_notebook_change",expect.objectContaining({p_kind:"correction"}));
 });
 it("accepts explicit first-party correction evidence and refuses newer third-party claims",()=>{
  const quote="I moved to Tokyo.";
  const entry=e("new",quote,"suggested");
  // Reviewed: MD5 here is a content fingerprint, not a secret.
  // nosemgrep: albarque-weak-hash-for-secret
  entry.reconciliation={kind:"update",reason:"Explicit correction",sources:[{verified:true,sourceType:"chat",evidenceQuote:quote,sourceHash:createHash("md5").update(quote).digest("hex")}] as never,targets:[],supersededIds:[]};
  expect(hasExplicitUserCorrection(entry)).toBe(true);
  expect(hasExplicitUserCorrection({...entry,sourceType:"gmail"})).toBe(false);
  expect(hasExplicitUserCorrection({...entry,reconciliation:{...entry.reconciliation!,sources:[{sourceType:"chat",sourceLabel:"Chat",evidenceQuote:quote}]}})).toBe(false);
 });
 it("preserves safe-mode controls and validates selected ownership IDs",async()=>{
  const {db,rpc}=dbFor("suggest_only");const entries=[e("a","Enjoys tea."),e("b","Enjoys tea at breakfast.")];
  expect(await tryAutomaticNotebookChange(job,entries,entries,db,"a")).toBe(false);
  expect(mock.run).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();
  expect(parseAutomaticChange(JSON.stringify({action:"merge",ids:["a","foreign"],title:"Tea",bodyMd:"Enjoys tea.",reason:"Same fact."}),entries)).toBeNull();
 });
 it("passes complete revision snapshots and a lease to the atomic commit",async()=>{
  const {db,rpc}=dbFor();const entries=[e("a","Enjoys tea."),e("b","Enjoys tea at breakfast.")];
  mock.run.mockResolvedValue({reply:JSON.stringify({action:"merge",ids:["a","b"],title:"Tea",bodyMd:"Enjoys tea at breakfast.",reason:"Combines overlapping tea preferences."})});
  expect(await tryAutomaticNotebookChange(job,entries,entries,db,"a")).toBe(true);
  expect(rpc).toHaveBeenCalledWith("om_apply_memory_notebook_change",expect.objectContaining({p_expected:[{id:"a",revision:1,status:"active"},{id:"b",revision:1,status:"active"}],p_job_id:"job",p_token:"token"}));
 });
 it("retains saved memory on uncertainty, different purposes, or invalid correction authority",async()=>{
  const {db,rpc}=dbFor();const entries=[e("a","Enrolled in doctoral program at Hollin."),e("b","Works as a teaching assistant at Hollin.")];
  expect(await tryAutomaticNotebookChange(job,entries,entries,db,"a")).toBe(false);
  const home=[e("a","Lives in Kyoto."),e("b","Lives in Tokyo.","suggested")];
  mock.run.mockResolvedValue({reply:JSON.stringify({action:"correction",ids:["a","b"],title:"Home",bodyMd:"Lives in Tokyo.",reason:"Newer."})});
  expect(await tryAutomaticNotebookChange(job,home,home,db,"a")).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
 });
 it("does not commit an invented classification summary",async()=>{
  const {db,rpc}=dbFor();mock.run.mockResolvedValue({reply:JSON.stringify({groupId:"study",groupTitle:"Study",summary:"Unsupported detail"})});
  await expect(processNotebookBatch(job,[e("a","Attends a seminar.")],db)).rejects.toThrow("Invalid notebook");
  expect(rpc).not.toHaveBeenCalled();
 });
 it("does not complete an oversized or unavailable comparison",async()=>{
  const {db}=dbFor();mock.run.mockResolvedValue({error:"LLM_BLOCKED: invalid_output"});
  await expect(processNotebookBatch(job,[e("a","Attends a seminar.")],db)).rejects.toThrow("LLM_BLOCKED");
 });
});
