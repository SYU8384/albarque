import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
  const result = await build({
    stdin: {resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {ApprovalInbox} from "./src/components/manager-workspace/ApprovalInbox";
import {SuggestionsPanel} from "./src/components/manager-workspace/SuggestionsPanel";
import en from "./messages/en.json";
import zh from "./messages/zh-CN.json";
const locale=document.documentElement.lang;
const item={id:'affiliation',kind:'proposal',title:'Hollin affiliation',reason:'Source-backed affiliation',status:'pending',created_at:'2026-10-21T00:00:00Z',updated_at:'2026-10-21T00:00:00Z',queue_updated_at:null,item_type:'create_affiliation',source_label:'Memory',group_key:'memory',due_at:null,priority:'normal',view:'suggested'};
const proposal={id:item.id,title:item.title,summary:'TA at Hollin SPSE',reason:item.reason,status:'pending',updatedAt:item.updated_at,source:{type:'note'},
  mutations:[{id:'m1',kind:'create_affiliation',affiliation:{personId:'person',organizationId:'organization',title:'TA',status:'current'}}],selectedMutationIds:['m1'],dependencies:[],knowledgeSuggestions:[],canApproveSelected:true,
  proposalSources:['s1','s2'].map(id=>({id,type:'note',sourceKey:'memory:entry',sourceId:'entry',label:'Doctoral supervisor and TA work at Hollin SPSE',relation:'source'})),
  fieldEvidence:['s1','s2'].map((sourceId,i)=>({id:'e'+i,proposalId:item.id,mutationId:'m1',sourceId,field:'affiliation',value:i,excerpt:'TA for Prof. Hale at Hollin SPSE.'})),
  proposalDependencies:[{id:'d1',proposalId:item.id,dependsOnProposalId:'organization',relation:'requires',title:'Hollin SPSE',status:'pending',destination:'relationships'}]};
const makeContact=(id,label,entityType)=>({...proposal,id,title:label,mutations:[{id:'m-'+id,kind:'create_contact',contact:{label,entityType,relationshipSummary:entityType==='person'?'Doctoral supervisor':'Hollin'}}],selectedMutationIds:['m-'+id],proposalDependencies:[],fieldEvidence:proposal.fieldEvidence.map(e=>({...e,mutationId:'m-'+id}))});
const person=makeContact('person','Prof. HALE Ruo','person'),org=makeContact('organization','Hollin SPSE','organization');
proposal.mutations[0].affiliation={personId:'mutation:m-person',organizationId:'mutation:m-organization',status:'current'};
proposal.proposalDependencies.push({id:'d2',proposalId:proposal.id,dependsOnProposalId:'person',relation:'requires',title:'Prof. HALE Ruo',status:'pending',destination:'relationships'});
window.requests=[];window.prerequisitesApproved=false;window.failOnce=false;window.identityUncertain=false;
window.fetch=async(url,init)=>{
 const u=String(url);
 if(u.includes('/api/suggestion-groups/')) {
  window.requests.push({url:u,method:init.method,body:JSON.parse(init.body)});
  await new Promise(r=>setTimeout(r,100));window.identityUncertain=false;
  return Response.json({proposalId:'person'});
 }

 if(u.endsWith('/relationship-review')) {
  if(init?.method==='POST'){window.requests.push({url:u,method:init.method,body:JSON.parse(init.body)});if(window.failOnce){window.failOnce=false;return Response.json({error:'A proposal changed. Refresh the review.'},{status:409});}await new Promise(r=>setTimeout(r,100));return Response.json({approved:true});}
  const group=window.identityUncertain?{id:'11111111-1111-4111-8111-111111111111',version:2,state:'unresolved',leaderId:'person',explanation:'Names overlap but identity is uncertain.',members:[{id:'22222222-2222-4222-8222-222222222222',title:'Prof. HALE Ruo',updatedAt:item.updated_at,description:{kind:'person',value:{label:'Prof. HALE Ruo',organization:'Hollin SPSE',notes:'First source'},aliases:['hale ruo'],sources:['memory:entry']}},{id:'33333333-3333-4333-8333-333333333333',title:'Prof. HALE Ruo (何 若)',updatedAt:item.updated_at,description:{kind:'person',value:{label:'Prof. HALE Ruo (何 若)',organization:'Hollin SPSE',notes:'Second source'},aliases:['hale ruo','何 若'],sources:['memory:entry']}}]}:undefined;
  return Response.json({rootId:proposal.id,blockedReason:group?'Resolve identity before approval.':undefined,packets:window.prerequisitesApproved?[proposal]:[{...person,duplicateGroup:group,canApproveSelected:!group},org,proposal],contacts:window.prerequisitesApproved?[{id:"saved-person",label:"Prof. HALE Ruo",entityType:"person"},{id:"saved-org",label:"Hollin SPSE",entityType:"organization"}]:[],contactReferences:{"m-person":"saved-person","m-organization":"saved-org"}});
 }
 window.requests.push({url:u,method:init?.method,body:init?.body?JSON.parse(init.body):undefined});
 if(u.includes('/api/approvals/proposal/')) return Response.json({item,proposal:{...proposal,proposalDependencies:proposal.proposalDependencies.map(d=>({...d,status:window.prerequisitesApproved?'approved':'pending'}))}});
 if(u.includes('/api/proposals/') && init?.method==='PATCH')return Response.json({proposal:{...proposal,status:'approved',mutations:[]}});
 if(u.includes('/api/workspace'))return Response.json({workspace:{proposalBatches:[]}});
 return Response.json({items:[item],total:1,counts:{suggested:1,later:0,history:0,attention:0},nextCursor:null});
};
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale={locale} messages={locale==='en'?en:zh}>{document.documentElement.dataset.review==='cold'?<SuggestionsPanel destination='relationships'/>:<ApprovalInbox destination='relationships' followLinks={false}/>}</NextIntlClientProvider>);
`},
    loader:{".css":"empty",".module.css":"empty"},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",
    define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"},
    plugins:[{name:"fixtures",setup(b){
      b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
      b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
      b.onLoad({filter:/.*/,namespace:"fixture"},args=>({loader:"js",contents:args.path==='navigation'
        ? 'export const useSearchParams=()=>new URLSearchParams(window.location.search);export const usePathname=()=>"/relationships";'
        : "export const useManagerWorkspace=()=>({userId:'affiliation-fixture',workspace:{proposalBatches:[]},updateWorkspaceState:()=>{}});export const useOptionalManagerWorkspace=useManagerWorkspace;"}));
    }}],
  });script=result.outputFiles[0].text;
});

for(const locale of ["en","zh-CN"]) for(const width of [390,1280]) test('combined affiliation review '+locale+' '+width,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.setViewportSize({width,height:900});await page.setContent('<html lang="'+locale+'"><style>'+css+'</style><div id="root"></div></html>');await page.addScriptTag({content:script});
 await page.getByRole("button",{name:/Hollin affiliation/}).click();
 const dialog=page.getByRole("dialog",{name:locale==='en'?'Review relationship':'审核关系'});
 await expect(dialog.getByRole("combobox")).toHaveCount(0);
 await expect(dialog.getByRole("link",{name:'Doctoral supervisor and TA work at Hollin SPSE'})).toHaveCount(1);
 await expect(dialog.getByText('TA for Prof. Hale at Hollin SPSE.',{exact:true})).toHaveCount(1);
 const approve=dialog.getByRole('button',{name:locale==='en'?'Approve all 3':'批准全部 3 项'});
 await expect(approve).toBeEnabled();
 await dialog.getByRole('button',{name:locale==='en'?'Edit':'编辑',exact:true}).first().click();
 await dialog.getByLabel(locale==='en'?'Name':'名称',{exact:true}).fill('Reviewed Hale');
 await expect(approve).toBeDisabled();
 await dialog.getByRole('button',{name:locale==='en'?'Done':'完成',exact:true}).click();
 await expect(dialog.getByText('Reviewed Hale',{exact:true})).toHaveCount(2);
 await page.screenshot({path:info.outputPath('combined-review.png')});
 const box=await approve.boundingBox();expect(box!.y+box!.height).toBeLessThanOrEqual(900);expect(box!.x+box!.width).toBeLessThanOrEqual(width);
 await approve.focus();await page.keyboard.press('Enter');await page.keyboard.press('Enter');
 await expect(dialog).toHaveCount(0);
 const requests=await page.evaluate(()=>(window as any).requests);const posts=requests.filter((r:any)=>r.method==='POST');
 expect(posts).toHaveLength(1);expect(posts[0].body.packets).toHaveLength(3);expect(posts[0].body.edits['m-person']).toEqual({label:'Reviewed Hale'});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
});
for(const width of [390,1280]) test('cold combined review opens '+width,async({page})=>{
 await page.setViewportSize({width,height:900});
 await page.route('https://affiliation-fixture.invalid/**',route=>route.fulfill({contentType:'text/html',body:'<html lang="en" data-review="cold"><style>'+css+'</style><div id="root"></div></html>'}));
 await page.goto('https://affiliation-fixture.invalid/relationships?review=affiliation&reviewKind=proposal');await page.addScriptTag({content:script});
 const suggestions=page.getByRole('dialog',{name:'Suggestions',exact:true});await expect(suggestions).toBeVisible();
 await expect(suggestions.getByRole('complementary',{name:'Review relationship',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Approve all 3'})).toBeEnabled();
});
test('stale approval preserves edits across explicit refresh',async({page})=>{
 await page.setContent('<html lang="en"><style>'+css+'</style><div id="root"></div></html>');await page.addScriptTag({content:script});
 await page.getByRole("button",{name:/Hollin affiliation/}).click();
 const dialog=page.getByRole('dialog',{name:'Review relationship'});
 await dialog.getByRole('button',{name:'Edit',exact:true}).first().click();await dialog.getByLabel('Name',{exact:true}).fill('Keep this edit');await dialog.getByRole('button',{name:'Done',exact:true}).click();
 await page.evaluate(()=>{(window as any).failOnce=true;});await dialog.getByRole('button',{name:'Approve all 3'}).click();await expect(dialog.getByRole('alert')).toContainText('changed');
 await expect(dialog.getByRole('button',{name:'Approve all 3'})).toBeDisabled();await dialog.getByRole('button',{name:'Refresh review'}).click();
 await expect(dialog.getByText('Keep this edit',{exact:true})).toHaveCount(2);await expect(dialog.getByRole('button',{name:'Approve all 3'})).toBeEnabled();
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await expect(dialog).toHaveCount(0);
});

test('saved prerequisites reduce approval count and are not recreated',async({page})=>{
 await page.setContent('<html lang="en"><style>'+css+'</style><div id="root"></div></html>');await page.addScriptTag({content:script});await page.evaluate(()=>{(window as any).prerequisitesApproved=true;});
 await page.getByRole("button",{name:/Hollin affiliation/}).click();const dialog=page.getByRole('dialog',{name:'Review relationship'});
 await expect(dialog.getByText("Already saved",{exact:true})).toHaveCount(2);await expect(dialog.getByRole('button',{name:'Approve all 1'})).toBeEnabled();await dialog.getByRole('button',{name:'Approve all 1'}).click();
 const requests=await page.evaluate(()=>(window as any).requests);expect(requests.find((r:any)=>r.method==='POST').body.packets).toHaveLength(1);
});

for(const width of [390,1280])test('dark review editing organization and affiliation '+width,async({page},info)=>{
 await page.setViewportSize({width,height:800});await page.setContent('<html lang="en" data-theme="dark"><style>'+css+'</style><div id="root"></div></html>');await page.addScriptTag({content:script});
 await page.getByRole("button",{name:/Hollin affiliation/}).click();const dialog=page.getByRole('dialog',{name:'Review relationship'});
 await expect(dialog.getByRole('button',{name:'Approve all 3'})).toBeEnabled();
 await dialog.getByRole('button',{name:'Edit',exact:true}).nth(1).click();await dialog.getByLabel('Name',{exact:true}).fill('Reviewed SPSE');await dialog.getByRole('button',{name:'Done',exact:true}).click();
 await dialog.getByRole('button',{name:'Edit',exact:true}).nth(2).click();await dialog.getByLabel('Role',{exact:true}).fill('Supervisor');await dialog.getByLabel('Status',{exact:true}).selectOption('former');await dialog.getByRole('button',{name:'Done',exact:true}).click();
 await expect(dialog.getByText('Supervisor',{exact:true})).toBeVisible();await expect(dialog.getByText('Former',{exact:true})).toBeVisible();
 const button=dialog.getByRole('button',{name:'Approve all 3'});const box=await button.boundingBox();expect(box!.y+box!.height).toBeLessThanOrEqual(800);
 await page.screenshot({path:info.outputPath('dark-review.png')});
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();expect((await page.evaluate(()=>(window as any).requests)).filter((r:any)=>r.method==='POST')).toHaveLength(0);
});

for(const locale of ["en","zh-CN"])for(const width of [390,1280])for(const decision of ["same","separate"])test("identity group "+locale+" "+width+" "+decision,async({page},info)=>{
 await page.setViewportSize({width,height:900});await page.setContent('<html lang="'+locale+'"><style>'+css+'</style><div id="root"></div></html>');await page.addScriptTag({content:script});
 await page.evaluate(()=>{(window as any).identityUncertain=true;});
 await page.getByRole("button",{name:/Hollin affiliation/}).click();const dialog=page.getByRole("dialog",{name:locale==="en"?"Review relationship":"审核关系"});
 const approve=dialog.getByRole("button",{name:locale==="en"?"Approve all 3":"批准全部 3 项"});await expect(approve).toBeDisabled();
 await expect(dialog.getByRole("heading",{name:locale==="en"?"Are these the same?":"这些建议是否相同？"})).toBeVisible();
 await dialog.getByRole("button",{name:locale==="en"?"Edit":"编辑",exact:true}).first().click();await dialog.getByLabel(locale==="en"?"Name":"名称",{exact:true}).fill("Retain my edit");await dialog.getByRole("button",{name:locale==="en"?"Done":"完成",exact:true}).click();
 const button=dialog.getByRole("button",{name:decision==="same"?(locale==="en"?"Same":"相同"):(locale==="en"?"Keep separate":"保持独立"),exact:true});
 await button.scrollIntoViewIfNeeded();await button.focus();await page.keyboard.press("Enter");await page.keyboard.press("Enter");
 await expect(approve).toBeEnabled();await expect(dialog.getByText("Retain my edit",{exact:true})).toHaveCount(2);
 const requests=await page.evaluate(()=>(window as any).requests);const decisions=requests.filter((r:any)=>r.url.includes("/api/suggestion-groups/"));expect(decisions).toHaveLength(1);expect(decisions[0].body.decision).toBe(decision);expect(decisions[0].body.members).toHaveLength(2);expect(decisions[0].body.version).toBe(2);
 expect(requests.filter((r:any)=>r.url.endsWith("/relationship-review")&&r.method==="POST")).toHaveLength(0);
 const box=await approve.boundingBox();expect(box!.y+box!.height).toBeLessThanOrEqual(900);expect(box!.x+box!.width).toBeLessThanOrEqual(width);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("identity-review.png")});
});


test("a superseded affiliation URL opens its surviving combined review",async({page})=>{
 await page.setViewportSize({width:390,height:900});
 await page.route('https://affiliation-fixture.invalid/**',route=>route.fulfill({contentType:'text/html',body:'<html lang="en" data-review="cold"><style>'+css+'</style><div id="root"></div></html>'}));
 await page.goto('https://affiliation-fixture.invalid/relationships?review=old-affiliation&reviewKind=proposal');await page.addScriptTag({content:script});
 const suggestions=page.getByRole('dialog',{name:'Suggestions',exact:true});await expect(suggestions).toBeVisible();
 await expect(suggestions.getByRole('complementary',{name:'Review relationship',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Approve all 3'})).toBeEnabled();
 expect((await page.evaluate(()=>(window as any).requests)).some((r:any)=>r.url.includes('/api/approvals/proposal/old-affiliation'))).toBe(true);
});
