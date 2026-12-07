import {describe,it,expect,vi} from 'vitest';
import {processPresentationBatch} from './memory-presentation';
import {parseNotebookPresentation,presentationBatches,type NotebookState} from '@/lib/memory-notebook';
import type {CanonicalMemoryEntry} from '@/lib/types';
const entry={id:'advisor',status:'active',revision:1,section:'durable_memory',topicTitle:'Advising',bodyMd:'Main supervisor is Professor A.',firstObservedAt:'2026-01-01'} as CanonicalMemoryEntry;
const state:NotebookState={revision:4,groups:[{id:'study',title:'Study',position:0}],members:[{entryId:'advisor',groupId:'study',revision:1}]};
const output={groups:[{id:'study',title:'Study',sections:[{id:'supervisor',title:'Supervisor',claims:[{text:entry.bodyMd,evidence:[{entryId:entry.id,quote:entry.bodyMd}]}]}]}]};
const draft=()=>parseNotebookPresentation(JSON.stringify(output),presentationBatches([entry],state)[0],4)!;
const job={id:'job',user_id:'owner',lease_token:'lease',attempts:1};
function db(draftValue:unknown=null){const rpc=vi.fn(async()=>({data:true,error:null}));const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:{draft:draftValue},error:null})};return {rpc,from:()=>query};}
describe('background overview verification',()=>{
 it('checkpoints a draft with one inference and publishes nothing yet',async()=>{
  const database=db(),infer=vi.fn(async(_user:string,_prompt:string,_key:string)=>JSON.stringify(output));
  expect(await processPresentationBatch(job,[entry],state,database as never,infer)).toMatchObject({done:false,anchor:'~presentation'});
  expect(infer).toHaveBeenCalledTimes(1);expect(database.rpc).toHaveBeenCalledWith('om_save_memory_presentation',expect.objectContaining({p_verified:false,p_revision:4,p_token:'lease'}));
 });
 it('independently verifies a current draft before publishing',async()=>{
  const database=db(draft()),infer=vi.fn(async(_user:string,_prompt:string,_key:string)=>'{"supported":true}');
  await processPresentationBatch(job,[entry],state,database as never,infer);
  expect(infer.mock.calls[0][1]).toContain('Check every claim independently');
  expect(database.rpc).toHaveBeenCalledWith('om_save_memory_presentation',expect.objectContaining({p_verified:true,p_presentation:draft()}));
 });
 it('checkpoints concrete rejection feedback without publishing',async()=>{
  const database=db(draft());
  await processPresentationBatch(job,[entry],state,database as never,async()=>'{"supported":false,"issues":["Retain the source qualification."]}');
  expect(database.rpc).toHaveBeenCalledWith('om_save_memory_presentation',expect.objectContaining({p_verified:false,p_presentation:expect.objectContaining({reviewAttempt:1,reviewIssues:['Retain the source qualification.']})}));
 });
 it('repairs a rejected draft once per claim and preserves the durable budget',async()=>{
  const database=db({...draft(),reviewAttempt:1,reviewIssues:['Preserve uncertainty.']}),infer=vi.fn(async()=>JSON.stringify(output));
  await processPresentationBatch(job,[entry],state,database as never,infer);
  expect(infer).toHaveBeenCalledTimes(1);expect(infer.mock.calls[0]).toBeDefined();
  expect(database.rpc).toHaveBeenCalledWith('om_save_memory_presentation',expect.objectContaining({p_verified:false,p_presentation:expect.objectContaining({reviewAttempt:1})}));
 });
 it('publishes a repaired draft only with exact persisted metadata',async()=>{
  const pending={...draft(),reviewAttempt:1},database=db(pending);
  await processPresentationBatch(job,[entry],state,database as never,async()=>'{"supported":true,"issues":[]}');
  expect(database.rpc).toHaveBeenCalledWith('om_save_memory_presentation',expect.objectContaining({p_verified:true,p_presentation:pending}));
 });
 it('does not publish contradictory successful audit feedback',async()=>{
  const database=db(draft());
  await expect(processPresentationBatch(job,[entry],state,database as never,async()=>'{"supported":true,"issues":["Unsupported role."]}')).rejects.toThrow('Inconsistent');
  expect(database.rpc).not.toHaveBeenCalled();
 });
 it('keeps repair prompts compact rather than repeating attached evidence',async()=>{
  const database=db({...draft(),reviewAttempt:1,reviewIssues:['Retain qualification.']}),infer=vi.fn(async(_u:string,prompt:string)=>{expect(prompt).toContain('sourceEntryIds');expect(prompt).not.toContain('"quote":');return JSON.stringify(output);});
  await processPresentationBatch(job,[entry],state,database as never,infer);
 });
 it('regenerates stale drafts and propagates atomic revision rejection',async()=>{
  const database=db({...draft(),notebookRevision:3}),infer=vi.fn(async(_user:string,_prompt:string,_key:string)=>JSON.stringify(output));
  database.rpc.mockResolvedValue({data:null,error:{message:'MEMORY_STALE_REVIEW'}} as never);
  await expect(processPresentationBatch(job,[entry],state,database as never,infer)).rejects.toThrow('MEMORY_STALE_REVIEW');
  expect(infer.mock.calls[0][1]).toContain('Create a concise integrated reading view');
 });
 it('finishes only when every bounded batch has a current verified presentation',async()=>{
  const infer=vi.fn();expect(await processPresentationBatch(job,[entry],{...state,presentations:[draft()]},db() as never,infer)).toMatchObject({done:true});expect(infer).not.toHaveBeenCalled();
 });
 it('does not mutate presentation data on model failure',async()=>{
  const database=db();await expect(processPresentationBatch(job,[entry],state,database as never,async()=>{throw Error('Unavailable');})).rejects.toThrow('Unavailable');expect(database.rpc).not.toHaveBeenCalled();
 });
 it('does not publish an official advising role inferred from informal support',async()=>{
  const informal={...entry,bodyMd:'Prescott acts informally as a sub-advisor, but is not officially appointed.'};
  const invented={groups:[{id:'study',title:'Study',sections:[{id:'sub-advisor',title:'Official sub-advisor',claims:[{text:'Prescott is the official sub-advisor after informal support.',evidence:[{entryId:entry.id,quote:informal.bodyMd}]}]}]}]};
  const pending=parseNotebookPresentation(JSON.stringify(invented),presentationBatches([informal],state)[0],4)!;
  const database=db({...pending,reviewAttempt:2});
  await expect(processPresentationBatch(job,[informal],state,database as never,async()=>'{"supported":false,"issues":["Informal is not official."]}')).rejects.toThrow('evidence verification');
  expect(database.rpc).not.toHaveBeenCalled();
 });

 it('refreshes older generation views without removing the last validated presentation',async()=>{
  const database=db(),infer=vi.fn(async(_user:string,_prompt:string,_key:string)=>JSON.stringify(output));
  await processPresentationBatch(job,[entry],{...state,presentations:[{...draft(),generationVersion:1}]},database as never,infer);
  expect(infer).toHaveBeenCalledTimes(1);expect(database.rpc).toHaveBeenCalledWith('om_save_memory_presentation',expect.objectContaining({p_verified:false}));
  const payload=JSON.parse(infer.mock.calls[0][1].split('\n\n').at(-1)!);expect(payload.previousPresentation[0].sections[0]).toEqual({id:'supervisor',title:'Supervisor'});
 });

});
