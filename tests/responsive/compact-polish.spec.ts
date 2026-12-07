import {expect,test} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
let script:string;
test.beforeAll(async()=>{
const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {KnowledgeRouteSurface,RelationshipsRouteSurface} from "./src/components/manager-workspace/route-surfaces";
import {Sidebar} from "./src/components/chrome/Sidebar";
import SettingsLayout from "./src/app/[locale]/(app)/settings/layout";
import {initialWorkspace} from "./src/lib/sample-workspace";
import {ManagerWorkspaceContext} from "./src/components/manager-workspace/ManagerWorkspaceProvider";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
const locale=new URLSearchParams(location.search).get("locale")||"en";
const screen=new URLSearchParams(location.search).get("screen")||"work";
const relationshipContacts=screen==="relationships"?[
 {id:"person-1",label:"Clara Prescott",kind:"other",entityType:"person",status:"active",email:"prescott@hollin.jp",organization:"Hollin University",relationshipSummary:"Coordinates joint seminar sessions and encourages research conference participation with clear follow-up context.",notes:"Seminar context",updatedAt:"2026-10-20"},
 {id:"person-2",label:"Tetsuya Matsuda",kind:"other",entityType:"person",status:"active",email:"k.tetsu@example.com",relationshipSummary:"Consented to proceed with the sub-advisor application; final appointment remains unconfirmed.",notes:"Advisor context",updatedAt:"2026-10-20"},
 {id:"org-1",label:"School of Urban Studies and Economics",kind:"other",entityType:"organization",status:"active",notes:"Organization fixture",updatedAt:"2026-10-20"}
]:[];
const workspace={...initialWorkspace,notes:[],tasks:[{id:"saved-task",title:"Prepare the research briefing",status:"todo",priority:"medium",notes:"",updatedAt:"2026-10-20"}],plans:[],contacts:relationshipContacts};
window.noteCommands=[];
function Fixture(){const[current,setCurrent]=React.useState(workspace);window.fixtureWorkspace=current;const manager=new Proxy({userId:"polish-fixture",workspace:current,loadedWorkspace:current,persistWorkspaceMutation:async command=>{window.noteCommands.push(command);if(command.action!=="apply"||command.mutation.kind!=="create_note")throw Error("Unexpected note write");const note={...command.mutation,id:"created-note",trustState:"working",frontmatter:{},tags:[],sourceRefs:[],updatedAt:"2026-11-10"};setCurrent(value=>({...value,notes:[...value.notes,note]}));return{appliedRefs:[{objectType:"note",objectId:note.id}]};},newFolderName:"",activeNote:undefined,editingContactId:undefined,taskForm:{sourceType:""},calendarForm:{sourceType:""},contactForm:{label:"",localizedLabels:{},entityType:"person",email:"",organization:"",relationshipToUser:"",phone:"",location:"",status:"active",notes:""}},{get:(target,key)=>key in target?target[key]:()=>{}});
window.fetch=async(url)=>{
 const u=String(url);
 if((u.includes("/api/approvals")||u.includes("/api/review?resource=queue&")))return Response.json({items:[],total:0,counts:{suggested:0,later:0,history:0,attention:0}});
 if(u.includes("suggestion-settings"))return Response.json({preferences:{globalMode:"balanced",rules:[]},categories:[],visibility:{categories:{},showUncategorized:true}});
 if(u.includes("/suggestions"))return Response.json({counts:{for_you:0,consider:0},suggestions:[],categories:[],rejected:[],page:1,hasMore:false});
 if(u.includes("categories"))return Response.json({categories:[]});
 return Response.json({});
};
return <NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><ManagerWorkspaceContext.Provider value={manager}><div className="om-app-shell"><header className="om-brand-header">Albarque · Component verification</header><Sidebar active={screen==="settings"?"settings-account":screen} showAdmin onSelect={()=>{}}/><main className="om-main-content">{screen==="settings"?<SettingsLayout><h2>Account</h2><label>Display name<input className="om-input" defaultValue="Wen"/></label></SettingsLayout>:screen==="relationships"?<RelationshipsRouteSurface/>:<KnowledgeRouteSurface/>}</main></div></ManagerWorkspaceContext.Provider></NextIntlClientProvider>;}
createRoot(document.getElementById("root")).render(<Fixture/>);
`},bundle:true,write:false,format:"iife",platform:"browser",jsx:"automatic",loader:{".css":"empty", ".module.css": "empty"},define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"},plugins:[{name:"polish-fixture",setup(b){
b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));
b.onResolve({filter:/next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
b.onResolve({filter:/supabase-browser$/},()=>({path:"supabase",namespace:"fixture"}));
b.onLoad({filter:/.*/,namespace:"fixture"},({path})=>({loader:"tsx",resolveDir:process.cwd(),contents:path==="manager"?'import React from "react";export const ManagerWorkspaceContext=React.createContext(null);export const useManagerWorkspace=()=>React.useContext(ManagerWorkspaceContext);export const useOptionalManagerWorkspace=useManagerWorkspace;':path==="navigation"?'import{useSyncExternalStore}from"react";const subscribe=fn=>{window.addEventListener("popstate",fn);return()=>window.removeEventListener("popstate",fn)};const go=href=>{history.pushState({},"",href);window.dispatchEvent(new PopStateEvent("popstate"))};export const usePathname=()=>useSyncExternalStore(subscribe,()=>location.pathname);export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>({push:go,replace:go});':'export const createSupabaseBrowserClient=()=>({channel:()=>{const c={on:()=>c,subscribe:()=>c};return c;},removeChannel:()=>{}});'}));
}}]});script=result.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"])for(const screen of ["knowledge","settings","relationships"])for(const width of (screen==="relationships"?[320,390,1280]:[390,1280])){
test(`compact polish ${screen} ${locale} ${width}px`,async({page},info)=>{
const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
await page.setViewportSize({width,height:900});
await page.route("https://polish.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<html data-theme="${locale==="en"?"light":"dark"}"><style>${readFileSync("src/app/globals.css","utf8")}</style><div id="root"></div></html>`}));
await page.goto(`https://polish.fixture/${screen==="settings"?"settings/account":screen}?screen=${screen}&locale=${locale}`);await page.addScriptTag({content:script});
await expect(page.locator("main h1")).toHaveCount(1);
if(screen==="relationships"){
 await expect(page.getByText(locale==="en"?"2 people · 1 organization":"2 位联系人 · 1 个机构",{exact:true})).toBeVisible();
 await expect(page.getByRole("searchbox",{name:locale==="en"?"Search people":"搜索联系人"})).toBeVisible();
 await expect(page.locator(".om-relationship-card")).toHaveCount(2);
 await expect(page.locator(".om-relationship-card").first()).not.toContainText("active");
 await expect(page.locator(".om-relationship-card-organization").first()).toContainText("Hollin University");
 await expect(page.locator(".om-relationship-card").first()).toContainText("Hollin University");
 await expect(page.locator(".om-relationship-card").first()).not.toContainText("Coordinates joint seminar sessions");
 const add=page.getByRole("button",{name:locale==="en"?"Add person":"添加联系人",exact:true});await add.click();
 await expect(page.getByRole("textbox",{name:locale==="en"?"Name":"名称",exact:true})).toBeVisible();await expect(add).toHaveCount(0);
 await page.getByRole("button",{name:"Cancel",exact:true}).click();await expect(add).toBeVisible();
 await expect(page.getByRole("textbox",{name:locale==="en"?"Name":"名称",exact:true})).toHaveCount(0);
}else if(screen==="knowledge"){
 await expect(page.getByText(locale==="en"?"No notes yet":"暂无笔记",{exact:true})).toBeVisible();await expect(page.getByText("Select a note",{exact:true})).toHaveCount(0);
 await page.getByRole("button",{name:locale==="en"?"New note":"新建笔记",exact:true}).click();
 await page.getByLabel(locale==="en"?"Title":"标题",{exact:true}).fill("Unsent research note");
 await page.getByRole("dialog",{name:locale==="en"?"New note":"新建笔记",exact:true}).getByRole("button",{name:locale==="en"?"Create":"创建",exact:true}).click();
 const editor=page.getByRole("region",{name:"Unsent research note",exact:true});await expect(editor).toBeVisible();
 const source=locale==="en"?"Source":"源码";await editor.getByRole("button",{name:source,exact:true}).click();
 const draft=editor.getByRole("textbox",{name:source,exact:true});await draft.fill("Unsaved research details");
 const trigger=page.getByRole("button",{name:locale==="en"?/^Suggestions/:/^建议/});await trigger.click();
 await expect(page.getByRole("dialog",{name:locale==="en"?"Suggestions":"建议",exact:true})).toBeVisible();await page.keyboard.press("Escape");
 await expect(editor).toBeVisible();await expect(draft).toHaveValue("Unsaved research details");
 expect(await page.evaluate(()=>(window as any).noteCommands)).toHaveLength(1);
 expect(await page.evaluate(()=>(window as any).fixtureWorkspace.notes[0].bodyMd)).toBe("");
}else{
 const picker=page.locator(".om-settings-section-picker select");if(width<768){await expect(picker).toBeVisible();await picker.selectOption("/settings/plan");await expect(page).toHaveURL(/settings\/plan/);}else{await expect(picker).toBeHidden();await expect(page.getByRole("navigation",{name:locale==="en"?"Settings":"设置"})).toBeVisible();}
}
expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
expect(errors).toEqual([]);await page.screenshot({path:info.outputPath("compact-polish.png"),fullPage:true});
});}
