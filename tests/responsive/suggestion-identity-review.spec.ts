import {expect,test} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
let script:string;
const css=readFileSync("src/app/globals.css","utf8");
test.beforeAll(async()=>{
 const result=await build({
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {ProposalReviewSheet} from "./src/components/manager-workspace/ProposalReviewSheet";
import en from "./messages/en.json";
import zh from "./messages/zh-CN.json";
const locale=document.documentElement.lang;
const notes="This long source paragraph must remain readable while the identity is unresolved. ".repeat(12);
const quote="The same literal evidence is retained once.";
const source=(revision)=>({id:"source-"+revision,label:"Shared memory source",sourceKey:"memory:entry:revision:"+revision,sourceId:"entry"});
const value={label:"Prof. Example Person",notes,relationshipSummary:notes,organization:"Example Faculty"};
const group={id:"11111111-1111-4111-8111-111111111111",version:3,state:"unresolved",leaderId:"person",
 explanation:"Names overlap, but identity is not established.",
 members:[{id:"22222222-2222-4222-8222-222222222222",title:"Clarify first person",updatedAt:"2026-10-21T00:00:00Z",status:"pending",description:{kind:"person",value,aliases:["example person"],sources:["memory:entry"]},sources:[source(3)],evidence:[quote]},
 {id:"33333333-3333-4333-8333-333333333333",title:"Clarify second person",updatedAt:"2026-10-21T00:00:00Z",status:"pending",description:{kind:"person",value:{...value,label:"Example Person"},aliases:["example person"],sources:["memory:entry"]},sources:[source(5)],evidence:[quote]}]};
const packet={id:"person",title:"Pending identity",reason:"Source-backed review",summary:"Identity review",status:"pending",createdAt:"2026-10-21T00:00:00Z",updatedAt:"2026-10-21T00:00:00Z",primaryItemKind:"create_contact",proposalRevision:1,source:{type:"note"},sources:[],
 proposalSources:[{...source(5),type:"note",relation:"source"}],sourceCount:1,fieldEvidence:[{id:"old-evidence",proposalId:"person",sourceId:"source-5",field:"contact",excerpt:quote,value}],proposalDependencies:[],possibleDuplicates:[],conflicts:[],
 mutations:[{id:"mutation",kind:"create_contact",contact:{...value,entityType:"person",kind:"collaborator",status:"active"}}],selectedMutationIds:["mutation"],dependencies:[],knowledgeSuggestions:[],canApproveSelected:false,duplicateGroup:group};
window.decisions=[];window.approvals=[];
window.fetch=async(url,init)=>{window.decisions.push({url:String(url),body:JSON.parse(init.body)});await new Promise(r=>setTimeout(r,100));return Response.json({proposalId:"person"});};
function App(){const [open,setOpen]=useState(true),[current,setPacket]=useState(packet);return open?<ProposalReviewSheet packet={current} onRefresh={async id=>{window.refreshed=id;setPacket({...packet,duplicateGroup:undefined,canApproveSelected:true});}} contextual focusedConversationKey={null} busy={false} editingMutationId={null} editingTitle="" queueActions={<p>LEGACY QUESTION MUST STAY HIDDEN</p>} onClose={()=>setOpen(false)} onOpenEmail={()=>{}} onEditMutation={()=>{}} onEditingTitleChange={()=>{}} onPatch={(action)=>window.approvals.push(action)} onRevise={()=>{}}/>:<p>Closed</p>;}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><App/></NextIntlClientProvider>);
`},
  bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",loader:{".css":"empty",".module.css":"empty"},
  define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"},
  plugins:[{name:"provider",setup(b){
   b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
   b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
   b.onLoad({filter:/.*/,namespace:"fixture"},args=>({loader:"js",contents:args.path==="navigation"?'export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/relationships";':'export const useManagerWorkspace=()=>({workspace:{},userId:"fixture"});export const useOptionalManagerWorkspace=useManagerWorkspace;'}));
  }}],
 });script=result.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"])for(const width of [390,1280])test("unresolved identity remains readable "+locale+" "+width,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.setViewportSize({width,height:900});
 await page.setContent('<html lang="'+locale+'"><style>'+css+'</style><div id="root"></div></html>');await page.addScriptTag({content:script});
 const dialog=page.getByRole("dialog");
 await expect(dialog.getByRole("heading",{name:locale==="en"?"Are these the same?":"这些建议是否相同？"})).toBeVisible();
 await expect(dialog.getByText("LEGACY QUESTION MUST STAY HIDDEN")).toHaveCount(0);
 await expect(dialog.getByRole("link",{name:"Shared memory source"})).toHaveCount(1);
 await expect(dialog.getByText("The same literal evidence is retained once.",{exact:true})).toHaveCount(1);
 const dimensions=await dialog.locator(".suggestion-identity-review dd").evaluateAll(nodes=>nodes.map(n=>({width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height})));
 expect(dimensions.length).toBe(4);
 for(const box of dimensions){expect(box.width).toBeGreaterThan(100);expect(box.height).toBeLessThan(1800);}
 await expect(dialog.locator(".om-proposal-sheet-footer .om-button-primary")).toBeDisabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("unresolved-identity.png")});
 const same=dialog.getByRole("button",{name:locale==="en"?"Same":"相同",exact:true});
 await same.scrollIntoViewIfNeeded();await same.focus();await page.keyboard.press("Enter");await page.keyboard.press("Enter");
 await expect(dialog.getByRole("heading",{name:locale==="en"?"Are these the same?":"这些建议是否相同？",exact:true})).toHaveCount(0);
 await expect(dialog.locator(".om-proposal-sheet-footer .om-button-primary")).toBeEnabled();
 expect(await page.evaluate(()=>(window as typeof window & {refreshed:string}).refreshed)).toBe("person");
 expect(await page.evaluate(()=>(window as any).decisions.length)).toBe(1);
 expect(await page.evaluate(()=>(window as any).approvals)).toEqual([]);
 const decision=await page.evaluate(()=>(window as typeof window & {decisions:Array<{url:string;body:unknown}>}).decisions[0]);
 expect(decision).toEqual({url:"/api/suggestion-groups/11111111-1111-4111-8111-111111111111",body:{decision:"same",version:3,members:[{id:"22222222-2222-4222-8222-222222222222",updatedAt:"2026-10-21T00:00:00Z"},{id:"33333333-3333-4333-8333-333333333333",updatedAt:"2026-10-21T00:00:00Z"}],savedRecords:[]}});
 await dialog.getByRole("button",{name:locale==="en"?"Close proposal":"关闭提案",exact:true}).click();await expect(dialog).toHaveCount(0);
 expect(errors).toEqual([]);
});
