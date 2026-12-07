import { describe,it,expect } from "vitest";
import { emptyNotebook, notebookGroups, parseNotebookClassification, notebookExcerpt, presentationBatches, parseNotebookPresentation, notebookReadingGroups } from "./memory-notebook";
import type { CanonicalMemoryEntry } from "./types";
const e=(id:string,section="durable_memory")=>({id,section,status:"active",bodyMd:"Attends an urban studies seminar.",revision:2,firstObservedAt:"2026-01-01",topicTitle:"Seminars"} as CanonicalMemoryEntry);
describe("memory notebook organization",()=>{
 it("pins foundations first and moves a seminar out of preferences with a current classification",()=>{
  const state={revision:1,groups:[{id:"study",title:"Research & study",position:0}],members:[{entryId:"seminar",groupId:"study",revision:2}]};
  const groups=notebookGroups([e("seminar","preferences"),e("profile","user_profile")],state);
  expect(groups.map(g=>g.id)).toEqual(["user_profile","preferences","study"]);
  expect(groups[1].entries).toHaveLength(0);expect(groups[2].entries[0].id).toBe("seminar");
 });
 it("retains manual choices across edits while invalidating stale summaries",()=>{
  const state={revision:1,groups:[{id:"study",title:"Research",position:0,manual:true}],members:[{entryId:"seminar",groupId:"study",revision:1,manual:true}]};
  expect(notebookGroups([e("seminar")],state)[2].entries).toHaveLength(1);
  expect(parseNotebookClassification(JSON.stringify({groupId:"study",groupTitle:"New title",summary:"urban studies"}),e("seminar"),state)?.groupTitle).toBe("Research");
 });
 it("rejects invented summary facts and invalid slugs",()=>{
  expect(parseNotebookClassification('{"groupId":"study","groupTitle":"Study","summary":"Doctoral supervisor"}',e("a"),emptyNotebook)).toBeNull();
  expect(parseNotebookClassification('{"groupId":"other user","groupTitle":"Study","summary":""}',e("a"),emptyNotebook)).toBeNull();
  expect(notebookExcerpt("x".repeat(300))).toHaveLength(218);
 });
});

describe('integrated memory presentation',()=>{
 const entries=[{...e('advisor'),topicTitle:'Supervisor',bodyMd:'Main supervisor is Professor A.'},{...e('seminar'),bodyMd:'Attends Professor B seminar in fall 2026.'}];
 const state={revision:4,groups:[{id:'study',title:'Study',position:0}],members:entries.map(e=>({entryId:e.id,groupId:'study',revision:2}))};
 const batch=()=>presentationBatches(entries,state)[0];
 const overview=()=>({groups:[{id:'study',title:'Hollin studies',sections:[{id:'supervisor',title:'Supervisor',claims:[{text:'Main supervisor is Professor A.',evidence:[{entryId:'advisor',quote:'Main supervisor is Professor A.'}]}]},{id:'seminars',title:'Seminars',claims:[{text:'Attends Professor B seminar in fall 2026.',evidence:[{entryId:'seminar',quote:'Attends Professor B seminar in fall 2026.'}]}]}]}]});
 it('integrates evidence-linked roles without changing saved entries',()=>{
  const p=parseNotebookPresentation(JSON.stringify(overview()),batch(),4)!;
  const view=notebookReadingGroups(entries,{...state,presentations:[p]});
  expect(view.map(g=>g.id)).toEqual(['user_profile','preferences','study']);
  expect(view[2].sections?.map(s=>s.title)).toEqual(['Supervisor','Seminars']);
  expect(view[2].entries).toEqual(entries);
 });
 it('rejects invented quotes, foreign IDs and missing entry coverage',()=>{
  const data=overview();data.groups[0].sections[0].claims[0].evidence[0].quote='Sub-advisor is Professor A.';
  expect(parseNotebookPresentation(JSON.stringify(data),batch(),4)).toBeNull();
  const foreign=overview();foreign.groups[0].sections[0].claims[0].evidence[0].entryId='foreign';
  expect(parseNotebookPresentation(JSON.stringify(foreign),batch(),4)).toBeNull();
  const missing=overview();missing.groups[0].sections.pop();
  expect(parseNotebookPresentation(JSON.stringify(missing),batch(),4)).toBeNull();
 });
 it('falls back to current facts after a revision or organization change',()=>{
  const p=parseNotebookPresentation(JSON.stringify(overview()),batch(),4)!;
  expect(notebookReadingGroups(entries,{...state,revision:5,presentations:[p]})[2].sections).toBeUndefined();
  expect(notebookReadingGroups([{...entries[0],revision:3},entries[1]],{...state,presentations:[p]}).every(g=>!g.sections)).toBe(true);
 });
 it('isolates foundations and manual choices from automatic integration',()=>{
  const manual={...state,groups:[{...state.groups[0],manual:true},{id:'other-study',title:'Other',position:1}],members:[state.members[0],{...state.members[1],groupId:'other-study'}]};
  expect(presentationBatches(entries,manual)).toHaveLength(2);
 });
 it('bounds large inventories without losing entries or repeating reading anchors',()=>{
  const many=Array.from({length:30},(_,i)=>({...entries[0],id:'entry-'+i}));
  const big={...state,members:many.map(e=>({entryId:e.id,groupId:'study',revision:2}))};
  const batches=presentationBatches(many,big);
  expect(batches.every(b=>b.entries.length<=12)).toBe(true);
  expect(batches.flatMap(b=>b.entries)).toHaveLength(30);
  const presentations=batches.map(b=>parseNotebookPresentation(JSON.stringify({groups:[{id:'study',title:'Study',sections:b.entries.map(e=>({id:e.id,title:e.topicTitle,claims:[{text:e.bodyMd,evidence:[{entryId:e.id,quote:e.bodyMd}]}]}))}]}),b,4)!);
  const view=notebookReadingGroups(many,{...big,presentations});
  expect(view.filter(g=>g.id==='study')).toHaveLength(1);expect(view.find(g=>g.id==='study')?.entries).toHaveLength(30);
 });
 it('resolves selected source IDs to exact original multilingual text, never translated quotations',()=>{
  const refs=overview();for(const g of refs.groups)for(const section of g.sections)for(const claim of section.claims){
   const value=claim as unknown as {sourceEntryIds?:string[];evidence?:{entryId:string;quote:string}[]};value.sourceEntryIds=value.evidence!.map(e=>e.entryId);delete value.evidence;
  }
  const result=parseNotebookPresentation(JSON.stringify(refs),batch(),4)!;
  expect(result.generationVersion).toBe(2);expect(result.groups[0].sections[0].claims[0].evidence[0].quote).toBe(entries[0].bodyMd);
  const tiny={...entries[0],bodyMd:'喜喝茶'};const tinyBatch={...batch(),entries:[tiny]};
  expect(parseNotebookPresentation(JSON.stringify({groups:[{id:'study',title:'Study',sections:[{id:'tea',title:'Tea',claims:[{text:'喜喝茶',sourceEntryIds:[tiny.id]}]}]}]}),tinyBatch,4)).not.toBeNull();
  expect(parseNotebookPresentation(JSON.stringify({groups:[{id:'study',title:'Study',sections:[{id:'tea',title:'Tea',claims:[{text:'Tea',sourceEntryIds:['foreign']}]}]}]}),tinyBatch,4)).toBeNull();
 });

 it('retains a tentative primary fact in both generated and cached views',()=>{
  const tentative={...entries[0],bodyMd:'User appears to serve as a TA for Urban Analysis.'};
  const b={...batch(),entries:[tentative]};
  const data={groups:[{id:'study',title:'Study',sections:[{id:'teaching',title:'Teaching',claims:[{text:'Serves as a TA for Urban Analysis.',sourceEntryIds:[tentative.id]}]}]}]};
  expect(parseNotebookPresentation(JSON.stringify(data),b,4)).toBeNull();
  data.groups[0].sections[0].claims[0].text='Appears to serve as a TA for Urban Analysis.';
  const valid=parseNotebookPresentation(JSON.stringify(data),b,4)!;expect(valid).not.toBeNull();
  valid.groups[0].sections[0].claims[0].text='Serves as a TA for Urban Analysis.';
  expect(notebookReadingGroups([tentative],{...state,members:[state.members[0]],presentations:[valid]}).every(g=>!g.sections)).toBe(true);
 });

 it('retains an explicit informal advising relationship in generated and cached views',()=>{
  const advising={...entries[0],bodyMd:'Professor A is main advisor. Professor B is not an official sub-advisor but acts informally in that capacity.'};
  const b={...batch(),entries:[advising]},data={groups:[{id:'study',title:'Study',sections:[{id:'advising',title:'Advising',claims:[{text:'Professor A is main advisor. Professor B is not an official sub-advisor.',sourceEntryIds:[advising.id]}]}]}]};
  expect(parseNotebookPresentation(JSON.stringify(data),b,4)).toBeNull();
  data.groups[0].sections[0].claims[0].text='Professor A is main advisor. Professor B acts informally as sub-advisor, without official appointment.';
  const valid=parseNotebookPresentation(JSON.stringify(data),b,4)!;expect(valid).not.toBeNull();
  valid.groups[0].sections[0].claims[0].text='Professor B is not an official sub-advisor.';
  expect(notebookReadingGroups([advising],{...state,members:[state.members[0]],presentations:[valid]}).every(g=>!g.sections)).toBe(true);
 });
 it('preserves inclusive cohort ranges in generated and cached views',()=>{
  const program={...entries[0],bodyMd:'Enrolled in GSPS (博士後期課程, 2023年度以降入学者).'};
  const b={...batch(),entries:[program]},data={groups:[{id:'study',title:'Study',sections:[{id:'program',title:'Program',claims:[{text:'Enrolled in GSPS, 2023 cohort.',sourceEntryIds:[program.id]}]}]}]};
  expect(parseNotebookPresentation(JSON.stringify(data),b,4)).toBeNull();
  for(const text of ['Enrolled in GSPS, 2023 or later cohort.','GSPS在籍、2023年度以降入学者。','Enrolled in GSPS.']) {
   data.groups[0].sections[0].claims[0].text=text;expect(parseNotebookPresentation(JSON.stringify(data),b,4)).not.toBeNull();
  }
  data.groups[0].sections[0].claims[0].text='GSPS, 2023 or later cohort.';const valid=parseNotebookPresentation(JSON.stringify(data),b,4)!;
  valid.groups[0].sections[0].claims[0].text='GSPS, 2023 cohort.';
  expect(notebookReadingGroups([program],{...state,members:[state.members[0]],presentations:[valid]}).every(g=>!g.sections)).toBe(true);
 });
 it('keeps an integrated topic at its earliest contributing position',()=>{
  const paper={...entries[0],id:'paper',bodyMd:'Researches party systems.'};
  const grouped={revision:4,groups:[{id:'seminars',title:'Seminars',position:0},{id:'projects',title:'Projects',position:1},{id:'program',title:'Program',position:2}],members:[{entryId:'seminar',groupId:'seminars',revision:2},{entryId:'paper',groupId:'projects',revision:2},{entryId:'advisor',groupId:'program',revision:2}]};
  const all=[...entries,paper],b=presentationBatches(all,grouped)[0];
  const p=parseNotebookPresentation(JSON.stringify({groups:[{id:'program',title:'Academic life',sections:[{id:'study',title:'Advising and seminars',claims:[{text:'Advising and seminars.',sourceEntryIds:['advisor','seminar']}]}]},{id:'projects',title:'Projects',sections:[{id:'paper',title:'Paper',claims:[{text:paper.bodyMd,sourceEntryIds:['paper']}]}]}]}),b,4)!;
  expect(notebookReadingGroups(all,{...grouped,presentations:[p]}).map(g=>g.id)).toEqual(['user_profile','preferences','program','projects']);
 });

});
