import {test,expect} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
let script:string;const css=readFileSync("src/app/globals.css","utf8");
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {ProposalReviewSheet} from "./src/components/manager-workspace/ProposalReviewSheet";
import {AssistantIdentityProvider} from "./src/components/primitives/assistant-identity";
import {calendarSchemePreset} from "./src/lib/calendar-scheme";
import en from "./messages/en.json";import ja from "./messages/ja.json";import zh from "./messages/zh-CN.json";
const locale=document.documentElement.lang,name=document.documentElement.dataset.manager;
const packet={id:"calendar",title:"Meet Seito",reason:"",summary:"",status:"pending",createdAt:"2026-11-07",updatedAt:"2026-11-07",source:{type:"chat"},proposalRevision:2,sources:[],sourceCount:1,
 proposalSources:[{id:"source",type:"chat",sourceKey:"chat:turn",label:"maybe just add as a whole day event cause I am not sure about the time yet",sourceId:"turn",relation:"source"}],fieldEvidence:[],mutations:[{id:"event",kind:"create_calendar_item",calendarItem:{title:"Meet Seito",kind:"other",startsAt:"2026-11-08T12:00:00Z",allDay:true}}],selectedMutationIds:["event"],canApproveSelected:true,dependencies:[],knowledgeSuggestions:[]};
window.fetch=async()=>Response.json({scheme:calendarSchemePreset("simple")});window.revisions=[];
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en} timeZone="Asia/Tokyo"><AssistantIdentityProvider name={name}><ProposalReviewSheet packet={packet} focusedConversationKey={null} busy={false} editingMutationId={null} editingTitle="" onClose={()=>{}} onOpenEmail={()=>{}} onEditMutation={()=>{}} onEditingTitleChange={()=>{}} onPatch={()=>{}} onRevise={feedback=>window.revisions.push(feedback)}/></AssistantIdentityProvider></NextIntlClientProvider>);
`},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",loader:{".css":"empty",".module.css":"empty"},define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"},plugins:[{name:"fixture",setup(b){b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({loader:"js",contents:'export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/proposals";export const useManagerWorkspace=()=>({workspace:{},userId:"fixture"});export const useOptionalManagerWorkspace=useManagerWorkspace;'}));}}]});script=result.outputFiles[0].text;
});
for(const locale of ["en","ja","zh-CN"])for(const width of [390,752,1280])for(const theme of ["light","dark"])test(`named inset revision ${locale} ${width} ${theme}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.setViewportSize({width,height:820});const name=locale==="en"?"Mina":"Aoi";
 await page.setContent(`<html lang="${locale}" data-theme="${theme}" data-manager="${name}"><style>${css}</style><div id="root"></div></html>`);await page.addScriptTag({content:script});const dialog=page.getByRole("dialog"),form=dialog.locator(".om-proposal-revision-form"),textbox=form.locator("textarea");await expect(textbox).toHaveAttribute("placeholder",new RegExp(name));await textbox.scrollIntoViewIfNeeded();
 const box=await textbox.boundingBox(),sheet=await dialog.boundingBox();expect(box!.x-sheet!.x).toBeGreaterThanOrEqual(15);expect(sheet!.x+sheet!.width-box!.x-box!.width).toBeGreaterThanOrEqual(15);
 await expect(dialog.locator(".om-proposal-item-brief")).not.toContainText(/\d{1,2}:\d{2}/);
 if(theme==="dark")await expect(dialog).toHaveCSS("background-color","rgb(24, 30, 34)");
 expect(await textbox.evaluate(el=>!!el.closest(".om-proposal-sheet-body"))).toBe(true);await expect(dialog.locator(".om-proposal-sheet-footer")).toBeInViewport();
 const button=form.getByRole("button");await expect(button).toContainText(name);await expect(button).toBeDisabled();await textbox.fill("Keep the meeting all day");await expect(button).toBeEnabled();await button.click();expect(await page.evaluate(()=>(window as unknown as {revisions:string[]}).revisions)).toEqual(["Keep the meeting all day"]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);await page.screenshot({path:info.outputPath("revision-form.png")});
});
